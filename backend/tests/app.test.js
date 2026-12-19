const test=require('node:test');const assert=require('node:assert/strict');const request=require('supertest');
process.env.JWT_SECRET='a-long-enough-test-secret-which-is-not-used-for-production';
const {app,server}=require('../src/server');
const {pool,io}=require('../src/server');
const jwt=require('jsonwebtoken');
const {createCookieOptions,getTrustProxySetting,normalizeSameSite,parseAllowedOrigins}=require('../src/config');
test('health endpoint returns a clear unavailable status when PostgreSQL is absent',async()=>{const r=await request(app).get('/api/health');assert.ok([200,503].includes(r.status));assert.equal(r.body.ok,r.status===200);});
test('protected API routes reject anonymous access',async()=>{const r=await request(app).get('/api/projects');assert.equal(r.status,401);assert.equal(typeof r.body.error,'string');});
test('dashboard data is protected by authentication',async()=>{const r=await request(app).get('/api/dashboard');assert.equal(r.status,401);});
test('registration rejects invalid input before reaching the database',async()=>{const r=await request(app).post('/api/auth/register').send({name:'x',email:'bad',password:'short'});assert.equal(r.status,400);});
test('login rejects absent credentials before querying',async()=>{const r=await request(app).post('/api/auth/login').send({});assert.equal(r.status,401);});
test('task validation middleware is protected by authentication',async()=>{const r=await request(app).post('/api/projects/1/tasks').send({title:'Task',status:'invalid'});assert.equal(r.status,401);});
test('browser requests from unlisted origins are rejected',async()=>{const r=await request(app).get('/api/health').set('Origin','https://unlisted.invalid');assert.equal(r.status,403);assert.match(r.body.error,/Origin is not allowed/);});
test('configured browser origins retain credentialed CORS access',async()=>{const origin=parseAllowedOrigins(process.env.CLIENT_URL)[0];const r=await request(app).get('/api/health').set('Origin',origin);assert.equal(r.headers['access-control-allow-origin'],origin);assert.equal(r.headers['access-control-allow-credentials'],'true');});
test('SameSite values are trimmed and normalized to cookie-compatible values',()=>{assert.equal(normalizeSameSite(' None '),'none');assert.equal(normalizeSameSite('STRICT'),'strict');assert.equal(normalizeSameSite(''),'lax');assert.throws(()=>normalizeSameSite('invalid'),/COOKIE_SAME_SITE/);});
test('production COOKIE_SAME_SITE=none creates a secure cross-origin auth cookie',()=>{const cookie=createCookieOptions({NODE_ENV:'production',COOKIE_SAME_SITE:'none',COOKIE_SECURE:'true'});assert.equal(cookie.sameSite,'none');assert.equal(cookie.secure,true);assert.equal(cookie.httpOnly,true);});
test('local cookie defaults preserve lax same-site behavior and reject insecure SameSite none',()=>{const cookie=createCookieOptions({NODE_ENV:'development'});assert.equal(cookie.sameSite,'lax');assert.equal(cookie.secure,false);assert.throws(()=>createCookieOptions({NODE_ENV:'development',COOKIE_SAME_SITE:'none',COOKIE_SECURE:'false'}),/COOKIE_SECURE/);});
test('allowed origins are parsed and remain explicitly restricted',()=>{assert.deepEqual(parseAllowedOrigins(' https://aurel-frontend-xi.vercel.app/ , http://localhost:5500 '),['https://aurel-frontend-xi.vercel.app','http://localhost:5500']);assert.throws(()=>parseAllowedOrigins('https://example.com/path'),/origins without paths/);});
test('Render trusts one proxy hop while local development trusts no proxy',()=>{assert.equal(getTrustProxySetting({NODE_ENV:'production'}),1);assert.equal(getTrustProxySetting({NODE_ENV:'development'}),false);assert.equal(app.get('trust proxy'),getTrustProxySetting(process.env));});

test('project, task, status, and comment notifications persist for recipients only and support read updates',async()=>{
  const originalQuery=pool.query;const originalConnect=pool.connect;const originalTo=io.to;const saved=[];const emitted=[];let notificationId=1;let task={id:'50',project_id:'10',title:'Prepare launch',description:'',status:'todo',priority:'medium',assignee_id:'2',created_by:'1',due_date:null};
  const result=(rows=[])=>({rows,rowCount:rows.length});
  pool.query=async(sql,values=[])=>{
    const q=sql.replace(/\s+/g,' ').trim().toLowerCase();
    if(q.startsWith('select role from project_members'))return result([{role:'owner'}]);
    if(q.startsWith('select id,name,email from users where email='))return result([{id:'2',name:'Recipient',email:'recipient@example.test'}]);
    if(q.startsWith('insert into project_members'))return result([{project_id:'10',user_id:'2',role:'member'}]);
    if(q.startsWith('select 1 from project_members'))return result([{ '?column?':1 }]);
    if(q.startsWith('insert into tasks')){task={...task,id:'50',project_id:'10',title:values[1],description:values[2],status:values[3],priority:values[4],assignee_id:values[5],created_by:values[6],due_date:values[7]};return result([task]);}
    if(q.startsWith('select t.* from tasks'))return result([{...task}]);
    if(q.startsWith('update tasks set')){task={...task,title:values[0]||task.title,description:values[1]??task.description,status:values[2]||task.status,priority:values[3]||task.priority,assignee_id:values[4],due_date:values[5]??task.due_date};return result([{...task}]);}
    if(q.startsWith('insert into comments'))return result([{id:'70',task_id:'50',user_id:'1',content:values[2],created_at:new Date().toISOString()}]);
    if(q.startsWith('select name from users'))return result([{name:'Actor'}]);
    if(q.startsWith('select user_id from project_members'))return result([{user_id:'2'}]);
    if(q.startsWith('insert into notifications')){const n={id:String(notificationId++),recipient_id:String(values[0]),actor_id:String(values[1]),project_id:String(values[2]),task_id:values[3]===null?null:String(values[3]),type:values[4],message:values[5],is_read:false,created_at:new Date().toISOString()};saved.push(n);return result([n]);}
    if(q.startsWith('select * from notifications where recipient_id=')){const rows=saved.filter(n=>n.recipient_id===String(values[0])).sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,100);return result(rows);}
    if(q.startsWith('select count(*)::int as unread from notifications'))return result([{unread:saved.filter(n=>n.recipient_id===String(values[0])&&!n.is_read).length}]);
    if(q.startsWith('update notifications set is_read=true where recipient_id=')){for(const n of saved)if(n.recipient_id===String(values[0]))n.is_read=true;return result();}
    if(q.startsWith('update notifications set is_read=true where id=')){const n=saved.find(x=>x.id===String(values[0])&&x.recipient_id===String(values[1]));if(n)n.is_read=true;return result(n?[n]:[]);}
    throw new Error(`Unexpected SQL in notification test: ${q}`);
  };
  pool.connect=async()=>({query:async(sql,values=[])=>{const q=sql.trim().toLowerCase();if(['begin','commit','rollback'].includes(q))return result();return pool.query(sql,values);},release(){}});
  io.to=room=>({emit:(event,payload)=>emitted.push({room,event,payload})});
  try{
    const token=jwt.sign({id:'1'},process.env.JWT_SECRET);const auth={Authorization:`Bearer ${token}`};
    let r=await request(app).post('/api/projects/10/members').set(auth).send({email:'recipient@example.test'});assert.equal(r.status,201);
    r=await request(app).post('/api/projects/10/tasks').set(auth).send({title:'Prepare launch',assignee_id:'2'});assert.equal(r.status,201);
    r=await request(app).patch('/api/tasks/50').set(auth).send({status:'in_progress'});assert.equal(r.status,200);
    r=await request(app).post('/api/tasks/50/comments').set(auth).send({content:'A useful update'});assert.equal(r.status,201);
    r=await request(app).patch('/api/tasks/50').set(auth).send({status:'in_progress'});assert.equal(r.status,200);
    r=await request(app).patch('/api/tasks/50').set(auth).send({assignee_id:2,status:'in_progress'});assert.equal(r.status,200);
    assert.deepEqual(saved.map(n=>n.type),['project_added','task_assigned','task_status','task_comment']);
    assert.ok(saved.every(n=>n.recipient_id==='2'));
    assert.equal(emitted.filter(x=>x.event==='notification:new'&&x.room==='user:2').length,4);
    r=await request(app).get('/api/notifications').set(auth);assert.equal(r.status,200);assert.equal(r.body.notifications.length,0);assert.equal(r.body.unread,0);
    for(let i=0;i<101;i++)saved.push({id:String(notificationId++),recipient_id:'2',actor_id:'1',project_id:'10',task_id:null,type:'project_added',message:'Older notification',is_read:false,created_at:new Date(Date.now()-i*1000).toISOString()});
    const recipientToken=jwt.sign({id:'2'},process.env.JWT_SECRET);const recipientAuth={Authorization:`Bearer ${recipientToken}`};
    r=await request(app).get('/api/notifications').set(recipientAuth);assert.equal(r.status,200);assert.equal(r.headers['cache-control'],'private, no-store');assert.equal(r.body.notifications.length,100);assert.equal(r.body.unread,105);
    r=await request(app).patch(`/api/notifications/${saved[0].id}/read`).set(auth);assert.equal(r.status,404);
    r=await request(app).patch('/api/notifications/read-all').set(auth);assert.equal(r.status,200);
    r=await request(app).get('/api/notifications').set(recipientAuth);assert.equal(r.body.unread,105);
    r=await request(app).patch(`/api/notifications/${saved[0].id}/read`).set(recipientAuth);assert.equal(r.status,200);assert.equal(r.body.notification.is_read,true);
    r=await request(app).get('/api/notifications').set(recipientAuth);assert.equal(r.body.unread,104);
    r=await request(app).patch('/api/notifications/read-all').set(recipientAuth);assert.equal(r.status,200);
    r=await request(app).get('/api/notifications').set(recipientAuth);assert.equal(r.body.notifications.length,100);assert.equal(r.body.unread,0);
  }finally{pool.query=originalQuery;pool.connect=originalConnect;io.to=originalTo;}
});
