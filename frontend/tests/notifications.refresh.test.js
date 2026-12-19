const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createNotificationView() {
  const elements = new Map();
  const pending = [];
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        innerHTML: '', textContent: '', classList: { toggle() {} },
        addEventListener() {}, replaceChildren() {}
      });
      return elements.get(selector);
    },
    querySelectorAll() { return []; }
  };
  const context = {
    window: { AUREL_API_URL: 'http://localhost/api' }, document,
    fetch: () => new Promise(resolve => pending.push(resolve)), setTimeout() {}
  };
  const source = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  const instrumented = source.replace(/  boot\(\);\s*\}\)\(\);\s*$/, '  globalThis.ui={loadNotifications,renderNotifications};\n})();');
  vm.runInNewContext(instrumented, context);
  return { ...context.ui, document, pending };
}

function response(notifications) {
  return { ok: true, status: 200, json: async () => ({ notifications, unread: notifications.length }) };
}

test('an older response cannot hide a newer assignment notification', async () => {
  const view = createNotificationView();
  const older = view.loadNotifications();
  const newer = view.loadNotifications();
  view.pending[1](response([{ id: 2, message: 'New assignment', is_read: false }]));
  await newer;
  view.pending[0](response([{ id: 1, message: 'Older notification', is_read: false }]));
  await older;
  view.renderNotifications();
  assert.match(view.document.querySelector('#content').innerHTML, /New assignment/);
  assert.equal(view.document.querySelector('#unread').textContent, 1);
});

test('a stale failure does not replace the latest notification list', async () => {
  const view = createNotificationView();
  const older = view.loadNotifications();
  const newer = view.loadNotifications();
  view.pending[1](response([{ id: 1, message: 'Existing notification', is_read: false }]));
  await newer;
  view.pending[0]({ ok: false, status: 503, json: async () => ({ error: 'Unavailable' }) });
  await older;
  view.renderNotifications();
  assert.match(view.document.querySelector('#content').innerHTML, /Existing notification/);
});
