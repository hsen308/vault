const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function setup() {
  const context = vm.createContext({
    window: { addEventListener() {} },
    document: { getElementById() {}, querySelectorAll: () => [] }
  });
  vm.runInContext(source, context);
  return code => JSON.parse(vm.runInContext(`JSON.stringify(${code})`, context));
}

test('rolling days include today and count civil dates across month, year, and daylight-saving boundaries', () => {
  const run = setup();
  for (const [today, count, expected] of [
    ['2027-01-02', 10, '2026-12-24'],
    ['2027-01-02', 20, '2026-12-14'],
    ['2026-03-10', 10, '2026-03-01'],
    ['2027-01-02', 1, '2027-01-02']
  ]) {
    assert.deepEqual(run(`Object.values(spendingTrendBounds('custom', {unit: 'days', count: ${count}}, '${today}')).map(trendISO)`),
      [expected, today]);
  }
});

test('rolling calendar months clamp the original day in the earlier month', () => {
  const run = setup();
  for (const [today, count, expected] of [
    ['2024-03-31', 1, '2024-02-29'],
    ['2027-03-31', 1, '2027-02-28'],
    ['2027-03-31', 2, '2027-01-31'],
    ['2027-01-31', 2, '2026-11-30']
  ]) {
    assert.deepEqual(run(`Object.values(spendingTrendBounds('custom', {unit: 'months', count: ${count}}, '${today}')).map(trendISO)`),
      [expected, today]);
  }
});

test('exact bounds are inclusive and long windows keep spending totals while limiting the number of bars', () => {
  const run = setup();
  const records = [
    { type: 'expense', amount: 99, date: '2024-01-01' },
    { type: 'expense', amount: 7, date: '2024-01-02' },
    { type: 'expense', amount: 11, date: '2024-05-06' },
    { type: 'expense', amount: 3, date: '2025-03-05' },
    { type: 'expense', amount: 100, date: '2025-03-06' },
    { type: 'income', amount: 100, date: '2025-03-05' }
  ];
  const dataFor = (start, end) => run(`spendingTrendData(
    spendingTrendBounds('custom', {unit: 'dates', start: '${start}', end: '${end}'}, '2026-01-01'),
    ${JSON.stringify(records)}, 'custom')`);
  const long = dataFor('2024-01-02', '2025-03-05');
  assert.ok(long.dataPoints.length <= 31);
  assert.ok(long.bucketDays > 1);
  assert.equal(long.dataPoints[0], 7);
  assert.equal(long.dataPoints.at(-1), 3);
  assert.equal(long.dataPoints.reduce((total, amount) => total + amount), 21);
  assert.deepEqual(dataFor('2024-05-06', '2024-05-06').dataPoints, [11]);
  assert.deepEqual(dataFor('2024-05-07', '2024-05-07').dataPoints, [0]);
});

test('rejects unsupported inputs and restores targets by semantic period', () => {
  const run = setup();
  for (const invalid of [
    { unit: 'days', count: 0 },
    { unit: 'months', count: 1.25 },
    { unit: 'dates', end: '2024-05-07' },
    { unit: 'dates', start: '2024-05-08', end: '2024-05-07' },
    { unit: 'dates', start: '2027-02-29', end: '2027-03-01' }
  ]) {
    assert.equal(run(`readCustomTrendRange(${JSON.stringify(invalid)})`), null);
  }
  const saved = run(`validateBackup(JSON.parse(vaultBackupJSON({
    transactions: [],
    balances: [],
    settings: readPreferences({
      chartRange: 'custom',
      customTrendRange: {unit: 'days', count: 10},
      customSpendingTargets: {'days:10': 50, 'months:2': 300, 'dates:2024-05-06:2024-05-06': 25},
      monthlySpendingTarget: 200,
      fortnightSpendingTarget: 100
    })
  }))).settings`);
  assert.equal(saved.chartRange, 'custom');
  assert.deepEqual(saved.customTrendRange, { unit: 'days', count: 10 });
  assert.deepEqual(saved.customSpendingTargets, { 'days:10': 50, 'months:2': 300, 'dates:2024-05-06:2024-05-06': 25 });
  assert.equal(saved.monthlySpendingTarget, 200);
  assert.equal(saved.fortnightSpendingTarget, 100);
});
