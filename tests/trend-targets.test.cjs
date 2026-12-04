const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function setup() {
  const nodes = new Map(['Form', 'Label', 'Currency', 'Amount', 'Save', 'Remove',
    'Feedback', 'Actual', 'ProgressGroup', 'Summary', 'Progress'].map(name => [
    'spendingTarget' + name, {
      dataset: {},
      listeners: {},
      addEventListener(type, callback) { this.listeners[type] = callback; },
      setAttribute() {},
      removeAttribute() {},
      focus() {}
    }
  ]));
  class FixedDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [2027, 0, 2, 12]));
    }
  }
  const context = vm.createContext({
    window: { addEventListener() {}, setInterval() {} },
    document: { addEventListener() {}, querySelectorAll: () => [], getElementById: id => nodes.get(id) },
    Date: FixedDate
  });
  const run = code => vm.runInContext(code, context);
  run(source);
  run('setupEventListeners();');
  return { run, node: name => nodes.get('spendingTarget' + name) };
}

test('backs up independent targets in USD and gives legacy backups empty targets', () => {
  const { run } = setup();
  const settings = backup => JSON.parse(run('JSON.stringify(validateBackup(' + backup + ').settings)'));
  const legacy = settings('{transactions: []}');
  assert.equal(legacy.monthlySpendingTarget, null);
  assert.equal(legacy.fortnightSpendingTarget, null);
  const roundTrip = settings(`JSON.parse(vaultBackupJSON({
    transactions: [],
    balances: [],
    settings: readPreferences({dailyBudget: 42, monthlySpendingTarget: 350.25, fortnightSpendingTarget: 1 / 89000})
  }))`);
  assert.equal(roundTrip.monthlySpendingTarget, 350.25);
  assert.equal(roundTrip.fortnightSpendingTarget, 1 / 89000);
  assert.equal(roundTrip.dailyBudget, 42);
  assert.throws(() => settings('{transactions: [], settings: {monthlySpendingTarget: -1}}'), /invalid Vault settings/);
});

test('compares chart window spending with the independently saved target', () => {
  const { run, node } = setup();
  run(`
    state.monthlySpendingTarget = 30;
    state.fortnightSpendingTarget = 75;
    state.transactions = [
      {type: 'expense', amount: 200, date: '2026-12-19'},
      {type: 'expense', amount: 42, date: '2026-12-20'},
      {type: 'expense', amount: 16, date: '2027-01-01'},
      {type: 'expense', amount: 18, date: '2027-01-02'},
      {type: 'expense', amount: 15, date: '2027-01-31'},
      {type: 'income', amount: 50, date: '2027-01-02'}
    ];
    renderDailyChart();
  `);
  assert.match(node('Actual').textContent, /\$49\.00/);
  assert.match(node('Summary').textContent, /\$19\.00 over/);
  assert.equal(node('Progress').value, 100);
  run("state.chartRange = 'week'; renderDailyChart();");
  assert.match(node('Actual').textContent, /\$76\.00/);
  assert.match(node('Summary').textContent, /\$1\.00 over/);
  assert.equal(node('Amount').value, '75');
});

test('preserves an LBP draft across refreshes and switching periods', async () => {
  const { run, node } = setup();
  run(`
    state.currency = 'LBP';
    saveSettings = async changes => { Object.assign(state, changes); renderDailyChart(); return true; };
    renderDailyChart();
  `);
  const input = node('Amount');
  input.value = '1,234,567';
  input.listeners.input({ target: input });
  run("state.chartRange = 'week'; renderDailyChart(); state.currency = 'USD'; state.chartRange = 'month'; renderDailyChart();");
  assert.equal(input.value, '1,234,567');
  assert.equal(node('Currency').textContent, 'LBP');
  await node('Form').listeners.submit({ preventDefault() {} });
  assert.equal(run('state.monthlySpendingTarget'), 1234567 / 89000);
  assert.equal(node('Currency').textContent, 'USD');
  await node('Remove').listeners.click();
  assert.equal(run('state.monthlySpendingTarget'), null);
  assert.equal(node('ProgressGroup').hidden, true);
});

test('accepts correctly grouped USD and rejects unsupported currency precision', async () => {
  const { run, node } = setup();
  run(`
    saveSettings = async changes => { Object.assign(state, changes); renderDailyChart(); return true; };
    renderDailyChart();
  `);
  const input = node('Amount');
  const submit = async value => {
    input.value = value;
    input.listeners.input({ target: input });
    await node('Form').listeners.submit({ preventDefault() {} });
  };
  await submit('1,234.56');
  assert.equal(run('state.monthlySpendingTarget'), 1234.56);
  for (const invalid of ['0.001', '12,34', '1,23,456', '1,234.567']) {
    await submit(invalid);
    assert.equal(node('Feedback').dataset.error, 'true');
    assert.equal(run('state.monthlySpendingTarget'), 1234.56);
  }
  run("state.chartRange = 'week'; state.currency = 'LBP'; renderDailyChart();");
  await submit('0.5');
  assert.equal(node('Feedback').dataset.error, 'true');
  assert.equal(run('state.fortnightSpendingTarget'), null);
});
