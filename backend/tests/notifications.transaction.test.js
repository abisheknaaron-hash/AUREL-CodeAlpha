const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const databaseUrl = process.env.AUREL_TEST_DATABASE_URL;

test('isolated PostgreSQL notification lifecycle, recipient isolation, read state, and Socket.IO delivery', {
  skip: databaseUrl ? false : 'Set AUREL_TEST_DATABASE_URL to a disposable loopback E2E database.',
  timeout: 90000,
}, async () => {
  const parsed = new URL(databaseUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'E2E database must be loopback only');
  assert.match(parsed.pathname, /^\/aurel_notifications_e2e_test_[a-f0-9]{8}$/i, 'E2E database name must be unmistakably test-only');
  assert.equal(parsed.password, '', 'E2E database must not include credentials');
  parsed.searchParams.set('statement_timeout', '10000');
  parsed.searchParams.set('query_timeout', '15000');

  process.env.DATABASE_URL = parsed.toString();
  process.env.DATABASE_SSL = 'false';
  process.env.PGCONNECT_TIMEOUT = '5';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'isolated-aurel-postgres-e2e-secret-32-chars';
  process.env.CLIENT_URL = 'http://localhost:5500';
  process.env.COOKIE_SECURE = 'false';
  process.env.COOKIE_SAME_SITE = 'lax';

  const request = require(path.join(__dirname, '..', 'node_modules', 'supertest'));
  const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
  const { app, server, pool, io } = require('../src/server');
  const tag = parsed.pathname.slice(-8);
  const agents = [];
  const sockets = [];
  const originalConsoleError = console.error;

  const createAgent = () => {
    const agent = request.agent(app);
    const timed = {
      get: url => agent.get(url).timeout({ response: 10000, deadline: 15000 }),
      post: url => agent.post(url).timeout({ response: 10000, deadline: 15000 }),
      patch: url => agent.patch(url).timeout({ response: 10000, deadline: 15000 }),
      delete: url => agent.delete(url).timeout({ response: 10000, deadline: 15000 }),
      close: () => agent.close?.(),
    };
    agents.push(timed);
    return timed;
  };
  const register = async (agent, name, label) => {
    const email = `${label}-${tag}@example.test`;
    const response = await agent.post('/api/auth/register').send({ name, email, password: 'isolated-test-password-123' });
    assert.equal(response.status, 201, `registration failed for ${label}`);
    const me = await agent.get('/api/auth/me');
    assert.equal(me.status, 200);
    const authCookie = response.headers['set-cookie']?.[0]?.split(';', 1)[0];
    assert.match(authCookie || '', /^aurel=/, 'registration must issue the expected HTTP-only auth cookie');
    return { id: me.body.user.id, email, authCookie };
  };
  const count = async (sql, values = []) => Number((await pool.query(sql, values)).rows[0].count);
  const failInsertFor = (recipientId, type) => pool.query(
    'INSERT INTO aurel_test_notification_failures(recipient_id,type) VALUES($1,$2)', [recipientId, type],
  );
  const clearFailureFor = (recipientId, type) => pool.query(
    'DELETE FROM aurel_test_notification_failures WHERE recipient_id=$1 AND type=$2', [recipientId, type],
  );
  const connectSocket = (port, authCookie) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`, { headers: { Cookie: authCookie } });
    const client = { ws, events: [], projectEvents: [] };
    sockets.push(client);
    const timer = setTimeout(() => reject(new Error('Socket.IO connection timed out')), 7000);
    ws.on('error', error => { clearTimeout(timer); reject(error); });
    ws.on('close', () => { if (ws.readyState !== WebSocket.OPEN) clearTimeout(timer); });
    ws.on('message', raw => {
      const packet = raw.toString();
      if (packet.startsWith('0')) {
        ws.send('40');
      } else if (packet.startsWith('40')) {
        clearTimeout(timer);
        resolve(client);
      } else if (packet.startsWith('44')) {
        clearTimeout(timer);
        reject(new Error('Socket.IO rejected the test user token'));
      } else if (packet.startsWith('42')) {
        const [event, payload] = JSON.parse(packet.slice(2));
        if (event === 'notification:new') client.events.push(payload);
        else client.projectEvents.push({ event, payload });
      } else if (packet === '2') {
        ws.send('3');
      }
    });
  });
  const waitForType = async (client, type, occurrence) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (client.events.filter(event => event.type === type).length >= occurrence) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out waiting for Socket.IO event ${type}`);
  };
  const quietFailure = async action => {
    console.error = () => {};
    try { return await action(); } finally { console.error = originalConsoleError; }
  };

  try {
    await pool.query(`CREATE TABLE aurel_test_notification_failures (
      recipient_id BIGINT NOT NULL, type TEXT NOT NULL, PRIMARY KEY(recipient_id,type)
    )`);
    await pool.query(`CREATE FUNCTION aurel_test_fail_notification_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM aurel_test_notification_failures WHERE recipient_id=NEW.recipient_id AND type=NEW.type) THEN
          RAISE EXCEPTION 'isolated notification failure injection' USING ERRCODE='P0001';
        END IF;
        RETURN NEW;
      END
    $$`);
    await pool.query(`CREATE TRIGGER aurel_test_fail_notification_insert BEFORE INSERT ON notifications
      FOR EACH ROW EXECUTE FUNCTION aurel_test_fail_notification_insert()`);

    const ownerAgent = createAgent();
    const owner = await register(ownerAgent, 'Isolated Owner', 'owner');
    assert.equal((await ownerAgent.post('/api/auth/register').send({ name: 'Another Owner', email: owner.email, password: 'isolated-test-password-123' })).status, 409);
    const recipientAgent = createAgent();
    const recipient = await register(recipientAgent, 'Isolated Recipient', 'recipient');
    const socketPort = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
    const ownerSocket = await connectSocket(socketPort, owner.authCookie);
    const recipientSocket = await connectSocket(socketPort, recipient.authCookie);

    const projectResponse = await ownerAgent.post('/api/projects').send({ name: `Notification E2E ${tag}` });
    assert.equal(projectResponse.status, 201);
    const projectId = projectResponse.body.project.id;

    await failInsertFor(recipient.id, 'project_added');
    let response = await quietFailure(() => ownerAgent.post(`/api/projects/${projectId}/members`).send({ email: recipient.email }));
    assert.equal(response.status, 500);
    await clearFailureFor(recipient.id, 'project_added');
    assert.equal(await count('SELECT count(*) FROM project_members WHERE project_id=$1 AND user_id=$2', [projectId, recipient.id]), 0);
    assert.equal(await count('SELECT count(*) FROM notifications'), 0);
    assert.equal(recipientSocket.events.length, 0, 'failed share must emit no private event');

    response = await ownerAgent.post(`/api/projects/${projectId}/members`).send({ email: recipient.email });
    assert.equal(response.status, 201);
    await waitForType(recipientSocket, 'project_added', 1);
    assert.equal(await count('SELECT count(*) FROM project_members WHERE project_id=$1 AND user_id=$2', [projectId, recipient.id]), 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE recipient_id=$1 AND type=$2', [recipient.id, 'project_added']), 1);
    assert.equal(ownerSocket.events.length, 0, 'owner must not receive the recipient-only share event');
    assert(recipientSocket.events.every(event => String(event.recipient_id) === String(recipient.id)));

    response = await ownerAgent.post(`/api/projects/${projectId}/members`).send({ email: recipient.email });
    assert.equal(response.status, 409, 'duplicate membership remains rejected');
    assert.equal(await count('SELECT count(*) FROM notifications WHERE recipient_id=$1 AND type=$2', [recipient.id, 'project_added']), 1);
    assert.equal(recipientSocket.events.filter(event => event.type === 'project_added').length, 1);

    const beforeSelf = await count('SELECT count(*) FROM notifications');
    response = await ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Self assignment', assignee_id: owner.id });
    assert.equal(response.status, 201);
    assert.equal(await count('SELECT count(*) FROM notifications'), beforeSelf);
    assert.equal(ownerSocket.events.length, 0, 'self-assignment must not emit a notification');

    await failInsertFor(recipient.id, 'task_assigned');
    response = await quietFailure(() => ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Failed assignment', assignee_id: recipient.id }));
    assert.equal(response.status, 500);
    await clearFailureFor(recipient.id, 'task_assigned');
    assert.equal(await count('SELECT count(*) FROM tasks WHERE project_id=$1 AND title=$2', [projectId, 'Failed assignment']), 0);
    assert.equal(await count('SELECT count(*) FROM notifications'), beforeSelf);
    assert.equal(recipientSocket.events.filter(event => event.type === 'task_assigned').length, 0);

    const taskResponse = await ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Assigned to recipient', assignee_id: recipient.id });
    assert.equal(taskResponse.status, 201);
    const taskId = taskResponse.body.task.id;
    await waitForType(recipientSocket, 'task_assigned', 1);
    assert.equal(await count('SELECT count(*) FROM tasks WHERE id=$1 AND assignee_id=$2', [taskId, recipient.id]), 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND recipient_id=$2 AND type=$3', [taskId, recipient.id, 'task_assigned']), 1);
    assert.equal(ownerSocket.events.length, 0);

    response = await ownerAgent.patch(`/api/tasks/${taskId}`).send({ assignee_id: recipient.id });
    assert.equal(response.status, 200);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND type=$2', [taskId, 'task_assigned']), 1);
    assert.equal(recipientSocket.events.filter(event => event.type === 'task_assigned').length, 1, 'unchanged assignment must not duplicate a notification');

    const otherAgent = createAgent();
    const other = await register(otherAgent, 'Isolated Other Recipient', 'other');
    const otherSocket = await connectSocket(socketPort, other.authCookie);
    response = await ownerAgent.post(`/api/projects/${projectId}/members`).send({ email: other.email });
    assert.equal(response.status, 201);
    await waitForType(otherSocket, 'project_added', 1);
    assert.equal(ownerSocket.events.length, 0);
    assert.equal(recipientSocket.events.length, 2, 'another user’s share event must not leak to the first recipient');

    await failInsertFor(other.id, 'task_assigned');
    response = await quietFailure(() => ownerAgent.patch(`/api/tasks/${taskId}`).send({ assignee_id: other.id }));
    assert.equal(response.status, 500);
    await clearFailureFor(other.id, 'task_assigned');
    assert.equal(await count('SELECT count(*) FROM tasks WHERE id=$1 AND assignee_id=$2', [taskId, recipient.id]), 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND recipient_id=$2', [taskId, other.id]), 0);
    assert.equal(otherSocket.events.length, 1, 'failed reassignment must emit no event');
    assert.equal(recipientSocket.events.length, 2);

    response = await ownerAgent.patch(`/api/tasks/${taskId}`).send({ assignee_id: other.id });
    assert.equal(response.status, 200);
    await waitForType(otherSocket, 'task_assigned', 1);
    assert.equal(await count('SELECT count(*) FROM tasks WHERE id=$1 AND assignee_id=$2', [taskId, other.id]), 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND recipient_id=$2 AND type=$3', [taskId, other.id, 'task_assigned']), 1);
    assert.equal(ownerSocket.events.length, 0);
    assert.equal(recipientSocket.events.length, 2, 'reassignment event must reach only the new assignee');

    response = await ownerAgent.patch(`/api/tasks/${taskId}`).send({ status: 'in_progress' });
    assert.equal(response.status, 200);
    await waitForType(otherSocket, 'task_status', 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND recipient_id=$2 AND type=$3', [taskId, other.id, 'task_status']), 1);

    response = await ownerAgent.post(`/api/tasks/${taskId}/comments`).send({ content: 'Isolated comment notification' });
    assert.equal(response.status, 201);
    await waitForType(otherSocket, 'task_comment', 1);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1 AND recipient_id=$2 AND type=$3', [taskId, other.id, 'task_comment']), 1);
    assert.deepEqual(otherSocket.events.map(event => event.type), ['project_added', 'task_assigned', 'task_status', 'task_comment']);
    assert.deepEqual(recipientSocket.events.map(event => event.type), ['project_added', 'task_assigned']);
    assert(otherSocket.events.every(event => String(event.recipient_id) === String(other.id)));
    assert(recipientSocket.events.every(event => String(event.recipient_id) === String(recipient.id)));
    assert.equal(ownerSocket.events.length, 0);

    const ownerFeed = await ownerAgent.get('/api/notifications');
    const recipientFeed = await recipientAgent.get('/api/notifications');
    const otherFeed = await otherAgent.get('/api/notifications');
    assert.equal(ownerFeed.status, 200);
    assert.deepEqual(ownerFeed.body.notifications, []);
    assert.equal(ownerFeed.body.unread, 0);
    assert.equal(recipientFeed.status, 200);
    assert.equal(recipientFeed.body.notifications.length, 2);
    assert.equal(recipientFeed.body.unread, 2);
    assert(recipientFeed.body.notifications.every(notification => String(notification.recipient_id) === String(recipient.id)));
    assert.equal(otherFeed.status, 200);
    assert.equal(otherFeed.body.notifications.length, 4);
    assert.equal(otherFeed.body.unread, 4);
    assert(otherFeed.body.notifications.every(notification => String(notification.recipient_id) === String(other.id)));

    response = await ownerAgent.patch(`/api/notifications/${recipientFeed.body.notifications[0].id}/read`);
    assert.equal(response.status, 404, 'owner cannot mark another user’s notification as read');
    response = await recipientAgent.patch(`/api/notifications/${recipientFeed.body.notifications[0].id}/read`);
    assert.equal(response.status, 200);
    let refreshedRecipientFeed = await recipientAgent.get('/api/notifications');
    assert.equal(refreshedRecipientFeed.body.unread, 1);
    assert.equal(refreshedRecipientFeed.body.notifications.filter(notification => notification.is_read).length, 1);
    response = await recipientAgent.patch('/api/notifications/read-all');
    assert.equal(response.status, 200);
    refreshedRecipientFeed = await recipientAgent.get('/api/notifications');
    assert.equal(refreshedRecipientFeed.body.notifications.length, 2, 'refresh retains stored notifications');
    assert.equal(refreshedRecipientFeed.body.unread, 0);
    assert(refreshedRecipientFeed.body.notifications.every(notification => notification.is_read));
    assert.equal((await otherAgent.get('/api/notifications')).body.unread, 4, 'marking the recipient’s notifications must not affect another user');
    assert.equal(recipientSocket.events.length, 2, 'refreshing reads must not create duplicate notifications');

    const persisted = await pool.query('SELECT recipient_id,type,message,is_read FROM notifications ORDER BY id');
    assert.equal(persisted.rowCount, 6);
    assert.equal(persisted.rows.filter(notification => String(notification.recipient_id) === String(recipient.id)).length, 2);
    assert.equal(persisted.rows.filter(notification => String(notification.recipient_id) === String(other.id)).length, 4);
    assert.equal(persisted.rows.find(notification => notification.type === 'project_added').message, 'You were added to a project.');
    assert.equal(persisted.rows.find(notification => notification.type === 'task_assigned' && String(notification.recipient_id) === String(recipient.id)).message, 'You were assigned “Assigned to recipient”.');
    assert.equal(persisted.rows.find(notification => notification.type === 'task_status').message, '“Assigned to recipient” moved to in progress.');
    assert.equal(persisted.rows.find(notification => notification.type === 'task_comment').message, 'A comment was added to “Assigned to recipient”.');

    // Authentication and session lifecycle through the production HTTP routes.
    const loginAgent = createAgent();
    response = await loginAgent.post('/api/auth/login').send({ email: owner.email.toUpperCase(), password: 'isolated-test-password-123' });
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie']?.[0] || '', /^aurel=.*HttpOnly/i);
    assert.equal((await loginAgent.get('/api/auth/me')).body.user.id, owner.id);
    assert.equal((await ownerAgent.post('/api/auth/login').send({ email: owner.email, password: 'incorrect-test-password' })).status, 401);
    const passwordHash = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [owner.id])).rows[0].password_hash;
    assert.match(passwordHash, /^\$2[aby]\$/);
    response = await loginAgent.post('/api/auth/logout');
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie']?.[0] || '', /aurel=;/);
    assert.equal((await loginAgent.get('/api/auth/me')).status, 401);

    // Project and board read permissions are scoped to membership.
    const outsiderAgent = createAgent();
    const outsider = await register(outsiderAgent, 'Isolated Outsider', 'outsider');
    const outsiderSocket = await connectSocket(socketPort, outsider.authCookie);
    response = await outsiderAgent.get(`/api/projects/${projectId}`);
    assert.equal(response.status, 404);
    assert.equal((await outsiderAgent.get(`/api/projects/${projectId}/tasks`)).status, 404);
    assert.equal((await outsiderAgent.get(`/api/tasks/${taskId}`)).status, 404);
    assert.equal((await outsiderAgent.get(`/api/tasks/${taskId}/comments`)).status, 404);
    assert.equal((await recipientAgent.patch(`/api/projects/${projectId}`).send({ name: 'Forbidden', description: '' })).status, 403);
    assert.equal((await recipientAgent.delete(`/api/projects/${projectId}`)).status, 403);
    assert.equal((await recipientAgent.post(`/api/projects/${projectId}/members`).send({ email: outsider.email })).status, 403);

    // Project creation validates input and lists only projects the user can access.
    assert.equal((await ownerAgent.post('/api/projects').send({ name: '  ' })).status, 400);
    const ownerProjects = await ownerAgent.get('/api/projects');
    const recipientProjects = await recipientAgent.get('/api/projects');
    const outsiderProjects = await outsiderAgent.get('/api/projects');
    assert(ownerProjects.body.projects.some(project => String(project.id) === String(projectId)));
    assert(recipientProjects.body.projects.some(project => String(project.id) === String(projectId)));
    assert.equal(outsiderProjects.body.projects.some(project => String(project.id) === String(projectId)), false);

    // Existing task CRUD and validation behavior, including malformed calendar dates.
    assert.equal((await ownerAgent.get(`/api/projects/${projectId}/tasks`)).body.tasks.length, 2);
    assert.equal((await ownerAgent.get(`/api/tasks/${taskId}`)).body.task.id, taskId);
    response = await ownerAgent.patch(`/api/tasks/${taskId}`).send({ title: 'Edited assigned task', description: 'Updated description', priority: 'high', due_date: '2027-01-02' });
    assert.equal(response.status, 200);
    assert.equal(response.body.task.title, 'Edited assigned task');
    assert.equal(response.body.task.priority, 'high');
    response = await quietFailure(() => ownerAgent.patch(`/api/tasks/${taskId}`).send({ due_date: '2027-02-30' }));
    assert.equal(response.status, 400, 'impossible dates should be reported as invalid input');
    assert.equal((await pool.query('SELECT due_date::text FROM tasks WHERE id=$1', [taskId])).rows[0].due_date, '2027-01-02');
    assert.equal((await ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Invalid assignee', assignee_id: outsider.id })).status, 400);
    assert.equal((await ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Invalid status', status: 'blocked' })).status, 400);

    // Comment read/write authorization and deletion cleanup.
    response = await ownerAgent.get(`/api/tasks/${taskId}/comments`);
    const commentId = response.body.comments[0].id;
    assert.equal((await recipientAgent.patch(`/api/comments/${commentId}`).send({ content: 'not my comment' })).status, 403);
    assert.equal((await outsiderAgent.delete(`/api/comments/${commentId}`)).status, 404);
    response = await ownerAgent.patch(`/api/comments/${commentId}`).send({ content: 'Edited by author' });
    assert.equal(response.status, 200);
    assert.equal(response.body.comment.content, 'Edited by author');
    assert.equal((await ownerAgent.post(`/api/tasks/${taskId}/comments`).send({ content: '   ' })).status, 400);
    assert.equal((await ownerAgent.delete(`/api/comments/${commentId}`)).status, 200);

    const deleteTask = await ownerAgent.post(`/api/projects/${projectId}/tasks`).send({ title: 'Task deletion cascade', assignee_id: recipient.id });
    assert.equal(deleteTask.status, 201);
    const deleteTaskId = deleteTask.body.task.id;
    const deleteComment = await ownerAgent.post(`/api/tasks/${deleteTaskId}/comments`).send({ content: 'Cascade this comment' });
    assert.equal(deleteComment.status, 201);
    assert.ok(await count('SELECT count(*) FROM notifications WHERE task_id=$1', [deleteTaskId]));
    assert.equal((await ownerAgent.delete(`/api/tasks/${deleteTaskId}`)).status, 200);
    assert.equal(await count('SELECT count(*) FROM tasks WHERE id=$1', [deleteTaskId]), 0);
    assert.equal(await count('SELECT count(*) FROM comments WHERE task_id=$1', [deleteTaskId]), 0);
    assert.equal(await count('SELECT count(*) FROM notifications WHERE task_id=$1', [deleteTaskId]), 0);
    assert.equal((await ownerAgent.get(`/api/tasks/${deleteTaskId}`)).status, 404);

    // Removing a member must clear assigned tasks and revoke their existing project socket room.
    const removalProject = await ownerAgent.post('/api/projects').send({ name: `Removal E2E ${tag}` });
    assert.equal(removalProject.status, 201);
    const removalProjectId = removalProject.body.project.id;
    assert.equal((await ownerAgent.post(`/api/projects/${removalProjectId}/members`).send({ email: recipient.email })).status, 201);
    const removalTask = await ownerAgent.post(`/api/projects/${removalProjectId}/tasks`).send({ title: 'Clear on removal', assignee_id: recipient.id });
    assert.equal(removalTask.status, 201);
    recipientSocket.ws.send(`42${JSON.stringify(['project:join', removalProjectId])}`);
    ownerSocket.ws.send(`42${JSON.stringify(['project:join', removalProjectId])}`);
    outsiderSocket.ws.send(`42${JSON.stringify(['project:join', removalProjectId])}`);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await ownerAgent.delete(`/api/projects/${removalProjectId}/members/${owner.id}`)).status, 400);
    assert.equal((await recipientAgent.delete(`/api/projects/${removalProjectId}/members/${recipient.id}`)).status, 403);
    assert.equal((await ownerAgent.delete(`/api/projects/${removalProjectId}/members/${recipient.id}`)).status, 200);
    assert.equal(await count('SELECT count(*) FROM project_members WHERE project_id=$1 AND user_id=$2', [removalProjectId, recipient.id]), 0);
    assert.equal((await pool.query('SELECT assignee_id FROM tasks WHERE id=$1', [removalTask.body.task.id])).rows[0].assignee_id, null);
    const ownerEventsBeforeDelete = ownerSocket.projectEvents.length;
    await ownerAgent.patch(`/api/tasks/${removalTask.body.task.id}`).send({ title: 'After member removal' });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(ownerSocket.projectEvents.length > ownerEventsBeforeDelete, 'remaining project members should receive post-removal updates');
    assert.equal(recipientSocket.projectEvents.filter(event => event.payload?.title === 'After member removal').length, 0,
      'removed members must stop receiving project-room updates');
    assert.equal(outsiderSocket.projectEvents.filter(event => event.payload?.title === 'After member removal').length, 0,
      'nonmembers must not receive project-room updates');
    assert.equal((await recipientAgent.get(`/api/projects/${removalProjectId}`)).status, 404);

    // Project edits and deletes use the existing routes, and cascading cleanup stays consistent.
    const editedProject = await ownerAgent.patch(`/api/projects/${projectId}`).send({ name: `Edited ${tag}`, description: 'Updated' });
    assert.equal(editedProject.status, 200);
    assert.equal(editedProject.body.project.name, `Edited ${tag}`);
    const cleanupProject = await ownerAgent.post('/api/projects').send({ name: `Delete E2E ${tag}` });
    const cleanupProjectId = cleanupProject.body.project.id;
    const cleanupTask = await ownerAgent.post(`/api/projects/${cleanupProjectId}/tasks`).send({ title: 'Delete with project' });
    assert.equal(cleanupTask.status, 201);
    assert.equal((await recipientAgent.delete(`/api/projects/${cleanupProjectId}`)).status, 404);
    assert.equal((await ownerAgent.delete(`/api/projects/${cleanupProjectId}`)).status, 200);
    assert.equal(await count('SELECT count(*) FROM tasks WHERE project_id=$1', [cleanupProjectId]), 0);
    assert.equal(await count('SELECT count(*) FROM project_members WHERE project_id=$1', [cleanupProjectId]), 0);

    // A notification insert failure must not leave a saved comment without its event/notification.
    const commentsBeforeFailure = await count('SELECT count(*) FROM comments WHERE task_id=$1', [taskId]);
    const notificationsBeforeFailure = await count('SELECT count(*) FROM notifications');
    const commentEventsBeforeFailure = otherSocket.events.filter(event => event.type === 'task_comment').length;
    await failInsertFor(other.id, 'task_comment');
    response = await quietFailure(() => ownerAgent.post(`/api/tasks/${taskId}/comments`).send({ content: 'This insert must roll back' }));
    assert.equal(response.status, 500);
    await clearFailureFor(other.id, 'task_comment');
    assert.equal(await count('SELECT count(*) FROM comments WHERE task_id=$1', [taskId]), commentsBeforeFailure);
    assert.equal(await count('SELECT count(*) FROM notifications'), notificationsBeforeFailure);
    assert.equal(otherSocket.events.filter(event => event.type === 'task_comment').length, commentEventsBeforeFailure);
  } finally {
    console.error = originalConsoleError;
    await pool.query('DROP TRIGGER IF EXISTS aurel_test_fail_notification_insert ON notifications').catch(() => {});
    await pool.query('DROP FUNCTION IF EXISTS aurel_test_fail_notification_insert()').catch(() => {});
    await pool.query('DROP TABLE IF EXISTS aurel_test_notification_failures').catch(() => {});
    for (const agent of agents) agent.close?.();
    for (const client of sockets) {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.close();
    }
    if (server.listening) await new Promise(resolve => io.close(resolve));
    else io.close();
    await pool.end();
  }
});
