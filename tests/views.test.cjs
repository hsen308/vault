const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function setupViews() {
  const calls = [];
  const scrolls = [];
  const listeners = {};
  const fundsList = { children: [] };
  const olderFunds = { addEventListener(type, callback) { listeners.olderFunds = callback; } };
  const nodes = { fundsAdjustmentList: fundsList, btnShowOlderFunds: olderFunds };
  const panels = ['dashboard', 'daily', 'funds', 'analytics'].map(tab => ({
    id: `view-${tab}`,
    visible: tab === 'dashboard',
    classList: { toggle(name, visible) { this.panel.visible = visible; } }
  }));
  for (const panel of panels) panel.classList.panel = panel;
  const context = vm.createContext({
    window: {
      addEventListener() {},
      setInterval(callback) { listeners.minute = callback; },
      scrollTo(options) { scrolls.push([options.top, options.behavior, panels.find(panel => panel.visible)?.id]); }
    },
    document: {
      getElementById: id => nodes[id],
      addEventListener() {},
      querySelectorAll: selector => selector === '.ios-view' ? panels : []
    },
    record(name) {
      calls.push([name, panels.find(panel => panel.visible)?.id]);
    },
    setTimeout() {}
  });

  const run = code => vm.runInContext(code, context);
  run(source);
  run(`
    var testDate = '2027-01-01';
    getTodayISO = () => testDate;
    renderWalletMetrics = () => record('metrics');
    renderDailyChart = () => record('daily-chart');
    renderCategoryDonut = () => record('category-chart');
    renderTodayList = () => record('today');
    renderDailyGroupedList = () => record('history');
    var originalFundsRenderer = renderFundsView;
    renderFundsView = () => record('funds');
    renderAnalyticsView = () => record('analytics');
    setupEventListeners();
  `);
  return { calls, scrolls, run, tick: listeners.minute, fundsList, olderFunds, showOlderFunds: listeners.olderFunds };
}

test('entering a different tab scrolls to the top without moving scroll on refresh', () => {
  const { scrolls, run, tick } = setupViews();
  run(`renderAll(); switchTab('dashboard'); switchTab('funds'); renderAll(); switchTab('funds'); switchTab('unknown');`);
  tick();
  run(`switchTab('daily'); renderDailyGroupedList();`);
  assert.deepEqual(scrolls, [[0, 'instant', 'view-funds'], [0, 'instant', 'view-daily']]);
});

test('refresh updates the active tab and deferred views render when visible', () => {
  const { calls, run } = setupViews();
  run(`renderAll(); switchTab('analytics'); switchTab('daily'); switchTab('analytics');`);
  assert.deepEqual(calls, [
    ['metrics', 'view-dashboard'], ['daily-chart', 'view-dashboard'],
    ['category-chart', 'view-dashboard'], ['today', 'view-dashboard'],
    ['analytics', 'view-analytics'], ['history', 'view-daily']
  ]);

  calls.length = 0;
  run(`renderAll(); switchTab('daily'); switchTab('funds');`);
  assert.deepEqual(calls, [
    ['analytics', 'view-analytics'], ['history', 'view-daily'], ['funds', 'view-funds']
  ]);
});

test('rollover defers the date-sensitive renderers until their tabs are visible', () => {
  const { calls, run, tick } = setupViews();
  run(`renderAll(); switchTab('daily'); switchTab('analytics'); testDate = '2027-02-01';`);
  calls.length = 0;
  tick();
  run(`switchTab('daily'); switchTab('dashboard');`);
  assert.deepEqual(calls, [
    ['history', 'view-daily'], ['metrics', 'view-dashboard'], ['daily-chart', 'view-dashboard'],
    ['category-chart', 'view-dashboard'], ['today', 'view-dashboard']
  ]);
});

test('every funds entry is reachable and the expanded limit survives a refresh', () => {
  const { run, fundsList, olderFunds, showOlderFunds } = setupViews();
  run(`
    renderFundsView = originalFundsRenderer;
    state.adjustments = Array.from({ length: 22 }, (_, index) => ({
      amount: index + 1, date: '2027-01-01', source: 'Entry #' + (index + 1) + ' end'
    }));
    switchTab('funds');
  `);
  assert.match(fundsList.innerHTML, /Entry #10 end/);
  assert.doesNotMatch(fundsList.innerHTML, /Entry #11 end/);
  assert.equal(olderFunds.hidden, false);

  showOlderFunds();
  run('renderAll();');
  assert.match(fundsList.innerHTML, /Entry #20 end/);
  assert.doesNotMatch(fundsList.innerHTML, /Entry #21 end/);
  assert.equal(olderFunds.hidden, false);

  showOlderFunds();
  assert.match(fundsList.innerHTML, /Entry #22 end/);
  assert.equal(olderFunds.hidden, true);
});
