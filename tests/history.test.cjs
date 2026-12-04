const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

process.env.TZ = 'Asia/Beirut';

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadHistory() {
  class LocalMidnight extends Date {
    constructor(...args) {
      super(...(args.length ? args : ['2026-12-31T22:15:00Z']));
    }
  }
  const emptyTitle = {};
  const emptyMessage = {};
  const rows = {
    innerHTML: '',
    insertAdjacentHTML(position, html) { this.innerHTML += html; },
    lastElementChild: {
      lastElementChild: {
        insertAdjacentHTML(position, html) {
          const closing = /<\/div>\s*<\/div>\s*$/;
          rows.innerHTML = rows.innerHTML.replace(closing, tags => html + tags);
        }
      }
    },
    querySelectorAll: () => []
  };
  const elements = new Map([
    ['dailyGroupedContainer', rows],
    ['dailyEmptyState', {
      style: {},
      querySelector: selector => selector === 'h3' ? emptyTitle : emptyMessage
    }],
    ...['dailySearchInput', 'historyPeriod', 'historyShowMore',
      'historyPrevious', 'historyNext', 'historyExpenses', 'historyIncome', 'historyNet'
    ].map(id => [id, {}])
  ]);
  const document = {
    getElementById: id => elements.get(id),
    querySelector: () => document.activeFilter
  };
  const context = vm.createContext({ Date: LocalMidnight, document, navigator: {}, window: { addEventListener() {} } });
  vm.runInContext(source, context);
  const run = code => vm.runInContext(code, context);
  run(`
    state.transactions = [
      { id: 'future', date: '2027-03-04', type: 'expense', amount: 30, note: 'Future purchase' },
      { id: 'groceries', date: '2027-01-01', type: 'expense', amount: 6, note: 'Groceries' },
      { id: 'refund', date: '2027-01-01', type: 'income', amount: 20, note: 'Groceries refund' },
      { id: 'train', date: '2027-01-01', type: 'expense', amount: 9, note: 'Train' },
      { id: 'previous', date: '2026-12-31', type: 'expense', amount: 14, note: 'Previous year' },
      { id: 'deleted-date', type: 'income', amount: 1, note: 'Undated legacy entry' }
    ];
  `);
  return { run, elements, emptyTitle, document };
}

test('renders a transaction as one edit button with a readable label and no inline delete', () => {
  const { run } = loadHistory();
  const row = run(`renderTxRowHTML({
    id: 'legacy"record', type: 'expense', amount: 6,
    note: 'Groceries', category: 'Groceries', paymentMethod: 'Card'
  })`);
  assert.equal((row.match(/<button\b/g) || []).length, 1);
  assert.match(row, /<button[^>]+data-action="edit"[^>]+data-id="legacy&quot;record"/);
  assert.match(row, /aria-label="Edit expense: Groceries, \$6\.00"/);
  assert.doesNotMatch(row, /row-cat-badge|data-action="delete"/);
});

test('selecting a category updates its summary, closes the picker and returns focus', () => {
  const { run, elements } = loadHistory();
  const input = { value: 'Food & Dining' };
  const summary = { parentElement: { focus() { summary.focused = true; } } };
  const details = { open: true };
  const chip = { dataset: { cat: 'Groceries' }, classList: { toggle() {} }, setAttribute() {} };
  const picker = {
    addEventListener(type, listener) { this.select = listener; },
    querySelectorAll() { return [chip]; }
  };
  elements.set('sheetSelectedCategory', input);
  elements.set('sheetCategorySummary', summary);
  elements.set('sheetCategorySection', details);
  elements.set('sheetCategoryPicker', picker);
  run('updateCategoryChips()');
  assert.equal(summary.textContent, 'Food & Dining');
  picker.select({ target: { closest: () => chip } });
  assert.equal(input.value, 'Groceries');
  assert.equal(summary.textContent, 'Groceries');
  assert.equal(details.open, false);
  assert.equal(summary.focused, true);
});

test('defaults to the local month and composes search and type without affecting period totals', () => {
  const { run, elements, emptyTitle, document } = loadHistory();
  run('renderDailyGroupedList()');
  const rows = elements.get('dailyGroupedContainer');
  assert.match(rows.innerHTML, /Groceries refund/);
  assert.doesNotMatch(rows.innerHTML, /Previous year|Future purchase|Undated legacy entry/);
  assert.equal(elements.get('historyPeriod').value, '2027-01');
  assert.equal(elements.get('historyExpenses').textContent, '$15.00');
  assert.equal(elements.get('historyIncome').textContent, '$20.00');
  assert.equal(elements.get('historyNet').textContent, '$5.00');

  elements.get('dailySearchInput').value = 'groceries';
  document.activeFilter = { dataset: { typeFilter: 'expense' } };
  run('renderDailyGroupedList()');
  assert.match(rows.innerHTML, /Groceries/);
  assert.doesNotMatch(rows.innerHTML, /refund|Train/);
  assert.equal(elements.get('historyExpenses').textContent, '$15.00');
  assert.equal(elements.get('historyIncome').textContent, '$20.00');

  elements.get('dailySearchInput').value = 'missing';
  run('renderDailyGroupedList()');
  assert.equal(emptyTitle.textContent, 'No matching transactions');
});

test('steps through empty months and across years, with future and all-time access', () => {
  const { run, elements, emptyTitle } = loadHistory();
  run('renderDailyGroupedList()');
  const period = elements.get('historyPeriod');
  const rows = elements.get('dailyGroupedContainer');
  assert.match(period.innerHTML, /All time/);
  assert.match(period.innerHTML, /March 2027/);
  assert.match(period.innerHTML, /December 2026/);
  assert.doesNotMatch(period.innerHTML, /February 2027/);

  run('stepHistoryMonth(-1)');
  assert.equal(period.value, '2026-12');
  assert.equal(elements.get('historyPrevious').disabled, true);
  run('stepHistoryMonth(1); stepHistoryMonth(1)');
  assert.equal(period.value, '2027-02');
  assert.equal(emptyTitle.textContent, 'No transactions this month');
  run('stepHistoryMonth(1)');
  assert.equal(period.value, '2027-03');
  assert.match(rows.innerHTML, /Future purchase/);
  assert.equal(elements.get('historyNext').disabled, true);

  run("state.historyPeriod = 'all'; renderDailyGroupedList()");
  assert.match(rows.innerHTML, /Dec 31, 2026/);
  assert.match(rows.innerHTML, /Undated legacy entry/);
  assert.match(rows.innerHTML, /data-action="edit" data-id="previous"/);
  assert.match(rows.innerHTML, /data-action="edit" data-id="previous"/);
  assert.equal(elements.get('historyPrevious').disabled, true);
  assert.equal(elements.get('historyNext').disabled, true);
});

test('refreshes the selected month after a transaction is moved or removed', () => {
  const { run, elements, emptyTitle } = loadHistory();
  const period = elements.get('historyPeriod');
  const rows = elements.get('dailyGroupedContainer');
  run("state.historyPeriod = '2027-03'; renderDailyGroupedList()");
  assert.match(rows.innerHTML, /Future purchase/);

  run("state.transactions[0].date = '2027-04-03'; renderDailyGroupedList()");
  assert.equal(period.value, '2027-03');
  assert.match(period.innerHTML, /April 2027/);
  assert.equal(emptyTitle.textContent, 'No transactions this month');
  assert.equal(elements.get('historyExpenses').textContent, '$0.00');
  assert.equal(elements.get('historyNext').disabled, false);

  run("stepHistoryMonth(1); state.currency = 'LBP'; renderDailyGroupedList()");
  assert.match(rows.innerHTML, /Future purchase/);
  assert.equal(elements.get('historyExpenses').textContent, 'L.L 2,670,000');

  run('state.transactions.shift(); renderDailyGroupedList()');
  assert.equal(rows.innerHTML, '');
  assert.equal(elements.get('historyNext').disabled, true);
  assert.equal(elements.get('historyPrevious').disabled, false);
});

test('appends older batches with one complete daily heading for a day split across pages', () => {
  const { run, elements } = loadHistory();
  run(`
    state.transactions = Array.from({ length: 75 }, (_, id) => ({
      id: String(id), date: '2027-01-01', type: 'expense', amount: 1, note: 'Same day'
    }));
    state.transactions.push({ id: 'old', date: '2026-12-31', type: 'income', amount: 4, note: 'Earliest transfer' });
    state.historyPeriod = 'all';
    renderDailyGroupedList();
  `);
  const rows = elements.get('dailyGroupedContainer');
  const showMore = elements.get('historyShowMore');
  assert.equal(rows.innerHTML.match(/class="ios-list-row"/g).length, 50);
  assert.match(rows.innerHTML, /Spent \$75\.00/);
  assert.equal(showMore.hidden, false);

  run('showOlderHistory()');
  assert.equal(rows.innerHTML.match(/class="ios-list-row"/g).length, 76);
  assert.equal(rows.innerHTML.match(/Spent \$75\.00/g).length, 1);
  assert.match(rows.innerHTML, /Same day[\s\S]*Earliest transfer/);
  assert.equal(showMore.hidden, true);

  run('renderDailyGroupedList()');
  assert.equal(rows.innerHTML.match(/class="ios-list-row"/g).length, 76);
});

test('search reaches the earliest transaction without requiring older pages', () => {
  const { run, elements } = loadHistory();
  run(`
    state.transactions = Array.from({ length: 65 }, (_, id) => ({
      id: String(id), date: '2027-01-01', type: 'expense', amount: 1, note: 'Groceries'
    }));
    state.transactions.push({ id: 'old', date: '2026-12-31', type: 'income', amount: 4, note: 'Earliest transfer' });
    state.historyPeriod = 'all';
    renderDailyGroupedList();
  `);
  const rows = elements.get('dailyGroupedContainer');
  assert.doesNotMatch(rows.innerHTML, /Earliest transfer/);
  elements.get('dailySearchInput').value = 'earliest';
  run('renderDailyGroupedList()');
  assert.match(rows.innerHTML, /Earliest transfer/);
  assert.doesNotMatch(rows.innerHTML, /Groceries/);
  assert.equal(elements.get('historyIncome').textContent, '$4.00');
  assert.equal(elements.get('historyExpenses').textContent, '$65.00');
});
