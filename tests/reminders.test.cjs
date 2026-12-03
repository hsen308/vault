const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadTracker(overrides = {}) {
  const context = vm.createContext({ window: { addEventListener() {} }, ...overrides });
  vm.runInContext(source, context);
  return code => vm.runInContext(code, context);
}

test('checks local clock times and allows only a short delivery window', () => {
  const run = loadTracker();
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 12, 59))"), false);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 0))"), true);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 1))"), true);
  assert.equal(run("reminderIsDue('13:00', new Date(2026, 11, 2, 13, 2))"), false);
});

test('stops its interval when disabled or blocked without overwriting the open draft', () => {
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
  assert.equal(stops.at(-1), 2);
  assert.equal(fields.reminderTimeInput.value, '14:25');
  assert.equal(fields.reminderBanner.hidden, true);
});

test('claims each reminder once and releases a failed delivery for retry', async () => {
  const run = loadTracker();
  run(`
    var saved = new Map([['preferences', { reminderEnabled: true, reminderTime: '13:00', reminderTime2: '13:00' }]]);
    var notifications = [];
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
  await assert.rejects(run('deliver(1)'), /Simulated notification failure/);
  assert.equal(run("saved.has('reminderDelivery2')"), false);
  run('failNotification = false');
  await run('Promise.all([deliver(1), deliver(1)])');
  assert.equal(run('notifications.join()'), '0,1');
  run("now.setDate(3); saved.set('preferences', { reminderEnabled: false });");
  await run('deliver(0)');
  assert.equal(run('notifications.join()'), '0,1');
});
