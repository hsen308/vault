const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

process.env.TZ = 'Asia/Beirut';

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadTracker() {
  const dashboard = new Map([
    ['dailyTrendSubtitle', {}],
    ['dailySpendingChart', { getContext: () => ({}) }],
    ['dailyBudgetPercentage', {}],
    ['dailyBudgetFill', { style: {} }],
    ['dailyRemainingText', {}],
    ['fundsAdjustmentList', {}]
  ]);
  const charts = [];
  class Chart {
    constructor(canvas, config) {
      charts.push(config);
    }

    destroy() {}
  }
  class LocalMidnight extends Date {
    constructor(...args) {
      super(...(args.length ? args : ['2026-12-31T22:15:00Z']));
    }
  }
  const context = vm.createContext({
    window: { addEventListener() {} },
    document: { getElementById: id => dashboard.get(id), querySelectorAll: () => [] },
    Date: LocalMidnight,
    Chart
  });
  vm.runInContext(source, context);
  return { run: code => vm.runInContext(code, context), charts, dashboard };
}

test('converts USD amounts when the display currency is LBP', () => {
  const { run } = loadTracker();
  assert.equal(run('formatMoney(12.5)'), '$12.50');
  assert.equal(run("state.currency = 'LBP'; formatMoney(-12.5)"), '-L.L 1,112,500');
});

test('uses the local date at a year and month boundary', () => {
  const { run } = loadTracker();
  assert.equal(run('getTodayISO()'), '2027-01-01');
  assert.equal(run('getCurrentMonthISO()'), '2027-01');
  run(`
    state.transactions = [
      { type: 'expense', amount: 17, date: '2026-12-31' },
      { type: 'expense', amount: 23, date: '2027-01-01' },
      { type: 'income', amount: 55, date: '2027-01-01' }
    ];
  `);
  assert.equal(run('getSpentToday()'), 23);
  assert.equal(run('getSpentThisMonth()'), 23);
  assert.equal(run('getIncomeThisMonth()'), 55);
});

test('places chart values on their local calendar dates', () => {
  const { run, charts, dashboard } = loadTracker();
  run(`
    state.transactions = [
      { type: 'expense', amount: 17, date: '2026-12-31' },
      { type: 'expense', amount: 23, date: '2027-01-01' },
      { type: 'income', amount: 55, date: '2027-01-01' }
    ];
    renderDailyChart();
    state.chartRange = 'week';
    state.currency = 'LBP';
    renderDailyChart();
  `);
  assert.equal(charts[0].data.labels[0], 1);
  assert.equal(charts[0].data.datasets[0].data[0], 23);
  assert.equal(charts[1].data.labels.length, 14);
  assert.equal(charts[1].data.datasets[0].data.at(-2), 17);
  assert.equal(charts[1].data.datasets[0].data.at(-1), 23);
  assert.equal(charts[1].options.scales.y.ticks.callback(2), 'L.L 178,000');
  assert.match(dashboard.get('dailyTrendSubtitle').textContent, /14 days/);
});

test('groups category aliases and escapes saved row text and identifiers', () => {
  const { run } = loadTracker();
  run(`
    state.transactions = [
      { type: 'expense', category: 'Shopping', amount: 3 },
      { type: 'expense', category: 'Shopping & Gear', amount: 7 }
    ];
  `);
  assert.equal(run('getCategoryTotals().length'), 1);
  assert.equal(run('getCategoryTotals()[0][1].total'), 10);
  const html = run(`
    renderTxRowHTML({ id: 'test"<id>', type: 'expense', amount: 1, category: '<custom>', note: '<purchase>' });
  `);
  assert.match(html, /data-id="test&quot;&lt;id&gt;"/);
  assert.match(html, /&lt;custom&gt;/);
  assert.match(html, /&lt;purchase&gt;/);
});

test('shows decimal budget remainder and overage while filling at most 100%', () => {
  const { run, dashboard } = loadTracker();
  run(`
    state.dailyBudget = 24.35;
    state.transactions = [{ type: 'expense', amount: 18.21, date: getTodayISO() }];
    renderWalletMetrics();
  `);
  assert.equal(dashboard.get('dailyRemainingText').textContent, '$6.14 remaining today');
  run('state.transactions[0].amount = 27.1; renderWalletMetrics();');
  assert.equal(dashboard.get('dailyRemainingText').textContent, '$2.75 over target');
  assert.equal(dashboard.get('dailyBudgetPercentage').textContent, '111%');
  assert.equal(dashboard.get('dailyBudgetFill').style.width, '100%');
  run(`
    state.dailyBudget = 0.3;
    state.transactions[0].amount = 0.1;
    state.transactions.push({ type: 'expense', amount: 0.2, date: getTodayISO() });
    renderWalletMetrics();
  `);
  assert.equal(dashboard.get('dailyRemainingText').textContent, '$0.00 remaining today');
});

test('labels an exact balance entry without presenting it as an inflow', () => {
  const { run, dashboard } = loadTracker();
  run(`
    state.adjustments = [{ isCalibration: true, amount: 100, date: '2027-01-01' }];
    renderFundsView();
  `);
  const html = dashboard.get('fundsAdjustmentList').innerHTML;
  assert.match(html, /Exact balance set/);
  assert.match(html, />\$100\.00</);
});
