const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadTracker(overrides = {}) {
  const context = vm.createContext({ window: { addEventListener() {} }, navigator: {}, ...overrides });
  vm.runInContext(source, context);
  return code => vm.runInContext(code, context);
}

test('checks local clock times and allows only a short delivery window', () => {
  const run = loadTracker();
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 12, 59))"), false);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 0))"), true);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 1))"), true);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 9, 59))"), true);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 10))"), false);
  assert.equal(run("reminderIsDue('23:58', new Date(2026, 11, 3, 0, 1))"), false);
});

test('keeps checking when system notifications are blocked without overwriting the open draft', () => {
  const fields = { reminderTimeInput: { value: '14:25' }, reminderBanner: {} };
  let starts = 0;
  const stops = [];
  const Notification = { permission: 'granted' };
  const run = loadTracker({
    document: { getElementById: id => fields[id] },
    Notification,
    setInterval: () => ++starts,
    clearInterval: id => stops.push(id)
  });
  run('checkAndTriggerScheduledReminders = () => {}; state.reminderEnabled = true;');
  run('checkNotificationStatus(); checkNotificationStatus();');
  assert.equal(starts, 1);
  run('state.reminderEnabled = false; checkNotificationStatus();');
  assert.equal(stops.at(-1), 1);
  run('state.reminderEnabled = true; checkNotificationStatus();');
  assert.equal(starts, 2);
  Notification.permission = 'denied';
  run('checkNotificationStatus();');
  assert.deepEqual(stops, [1]);
  assert.equal(fields.reminderTimeInput.value, '14:25');
  assert.equal(fields.reminderBanner.hidden, true);
});

test('saves an enabled schedule without prompting for system permission', async () => {
  const fields = {
    btnSaveReminderSettings: { disabled: false },
    toggleReminder: { checked: true },
    reminderTimeInput: { value: '14:25' },
    reminderTime2Input: { value: '20:30' },
    reminderStatus: {}
  };
  const run = loadTracker({
    document: { getElementById: id => fields[id] },
    Notification: { permission: 'denied' },
    console
  });
  run('var savedSettings; saveSettings = async settings => { savedSettings = settings; return true; };');
  await run('saveReminderSettings()');
  assert.equal(run('savedSettings?.reminderEnabled'), true);
  assert.equal(run('savedSettings?.reminderTime'), '14:25');
  assert.match(fields.reminderStatus.textContent, /saved/i);
});

test('waits for a freshly installing worker and falls back when the worker rejects', async () => {
  const deliveries = [];
  const active = { active: {}, showNotification: async () => { deliveries.push('worker'); } };
  function Notification() {
    deliveries.push('desktop');
    queueMicrotask(() => this.onshow());
  }
  Notification.permission = 'granted';
  const serviceWorker = {
    getRegistration: async () => ({}),
    ready: Promise.resolve(active)
  };
  const run = loadTracker({
    Notification, navigator: { serviceWorker }, setTimeout, clearTimeout,
    console: { warn() {} }
  });
  run("getSpentToday = () => 0;");
  await run('sendReminderNotification(0, true)');
  assert.deepEqual(deliveries, ['worker']);
  active.showNotification = async () => { throw new Error('Worker delivery rejected'); };
  await run('sendReminderNotification(0, true)');
  assert.deepEqual(deliveries, ['worker', 'desktop']);
});

test('explains Home Screen setup and requests permission only from the test action', async () => {
  const fields = { reminderStatus: {} };
  let requests = 0;
  const navigator = { userAgent: 'iPhone' };
  const Notification = {
    permission: 'default',
    async requestPermission() {
      requests++;
      return 'granted';
    }
  };
  const run = loadTracker({ document: { getElementById: id => fields[id] }, navigator, Notification });
  run('var testSent = false; sendReminderNotification = async (_, test) => { testSent = test; }; var button = { disabled: false };');
  await run('sendTestNotification({ currentTarget: button })');
  assert.equal(requests, 0);
  assert.match(fields.reminderStatus.textContent, /Add to Home Screen/);
  navigator.standalone = true;
  await run('sendTestNotification({ currentTarget: button })');
  assert.equal(requests, 1);
  assert.equal(run('testSent'), true);
  assert.match(fields.reminderStatus.textContent, /Test notification sent/);
  assert.equal(run('button.disabled'), false);
});

test('reports a test alert failure and leaves the action available for another try', async () => {
  const fields = { reminderStatus: {} };
  const run = loadTracker({
    document: { getElementById: id => fields[id] },
    Notification: { permission: 'granted' },
    console: { warn() {} }
  });
  run("sendReminderNotification = async () => { throw new Error('Unavailable'); }; var button = { disabled: false };");
  await run('sendTestNotification({ currentTarget: button })');
  assert.match(fields.reminderStatus.textContent, /could not send a system alert/i);
  assert.equal(run('button.disabled'), false);
});

test('claims each reminder once and falls back once when a system alert fails', async () => {
  const document = { visibilityState: 'visible' };
  const Notification = { permission: 'granted' };
  const run = loadTracker({ document, Notification, console: { warn() {} } });
  run(`
    var saved = new Map([['preferences', { reminderEnabled: true, reminderTime: '13:00', reminderTime2: '13:00' }]]);
    var notifications = [];
    var inApp = [];
    showInAppReminder = () => inApp.push('shown');
    var failNotification = false;
    var tokenId = 0;
    newRecordId = prefix => prefix + ++tokenId;
    readRequests = (requests, callback) => callback(...requests);
    idbTransaction = async (names, mode, queue) => {
      let result;
      const store = {
        get: key => saved.get(key),
        put: record => saved.set(record.key, record),
        delete: key => saved.delete(key)
      };
      queue({ objectStore: () => store }, value => { result = value; });
      return result;
    };
    sendReminderNotification = async index => {
      if (failNotification) throw Error('Simulated notification failure');
      notifications.push(index);
    };
    var now = new Date(2026, 11, 2, 13, 0);
    var deliver = index => deliverScheduledReminder(REMINDER_SLOTS[index], index, now);
  `);
  await run('Promise.all([deliver(0), deliver(0)])');
  assert.equal(run('notifications.join()'), '0');
  run('failNotification = true');
  await run('Promise.all([deliver(1), deliver(1)])');
  assert.equal(run("saved.has('reminderDelivery2')"), true);
  assert.equal(run('inApp.length'), 1);
  assert.equal(run('notifications.join()'), '0');
  run("now.setDate(3); document.visibilityState = 'hidden';");
  await run('deliver(0)');
  assert.equal(run("saved.has('reminderDelivery1')"), false);
  run("document.visibilityState = 'visible'; failNotification = false;");
  Notification.permission = 'denied';
  await run('Promise.all([deliver(0), deliver(1)])');
  assert.equal(run('inApp.length'), 3);
  run("now.setDate(4); saved.set('preferences', { reminderEnabled: false });");
  await run('deliver(0)');
  assert.equal(run('notifications.join()'), '0');
  assert.equal(run('inApp.length'), 3);
});
