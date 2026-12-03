const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadTracker(database) {
  const context = vm.createContext({ window: { addEventListener() {} }, database });
  const run = code => vm.runInContext(code, context);
  run(source);
  run('db = database');
  return run;
}

test('restores pre-reminder and pre-input-currency backups', () => {
  const run = loadTracker();
  run(`
    var legacy = validateBackup({
      app: 'Vault Finance Engine',
      version: '2.0.0',
      settings: { currency: 'EUR', reminderTime: '20:30', baseBalance: -15, dailyBudget: 42 },
      transactions: [{ id: 'tx_1', type: 'expense', amount: 2.5, date: '2024-02-29' }]
    });
  `);
  assert.equal(run('legacy.settings.currency'), 'USD');
  assert.equal(run('legacy.settings.baseBalance'), -15);
  assert.equal(run('legacy.settings.dailyBudget'), 42);
  assert.equal(run('legacy.settings.reminderTime'), '13:00');
  assert.equal(run('legacy.settings.reminderTime2'), '20:30');
  assert.equal(run('legacy.balances.length'), 0);
  assert.equal(run('savedInputAmount(legacy.transactions[0])'), 2.5);
});

test('rejects impossible dates, duplicate IDs and dangling inflow links', () => {
  const run = loadTracker();
  run("var record = {id:'tx_1', type:'income', amount:2.5, date:'2024-02-29'};");
  assert.throws(() => run("validateBackup({transactions: [{...record, date: '2025-02-29'}]})"), /invalid/);
  assert.throws(() => run("validateBackup({transactions: [record, record]})"), /duplicate/);
  assert.throws(() => run(`
    validateBackup({
      transactions: [],
      balances: [{id:'bal_1', transactionId:'tx_1', amount:2.5, date:'2024-02-29'}]
    })
  `), /Funds record/);
});

test('uses the canonical USD amount to recover missing or inconsistent display values', () => {
  const run = loadTracker();
  assert.equal(run("savedInputAmount({amount: 10, inputCurrency: 'LBP_K'})"), 890);
  assert.equal(run("savedInputAmount({amount: 10, inputCurrency: 'LBP_K', inputAmount: 5})"), 890);
  assert.equal(run("savedInputAmount({amount: 10, inputCurrency: 'USD', inputAmount: 5})"), 10);
  assert.equal(run("savedInputAmount({amount: 11 / 89, inputCurrency: 'LBP_K', inputAmount: 11})"), 11);
});

test('preserves the exact stored USD amount when editing only a note', async () => {
  const run = loadTracker();
  run(`
    var replacement;
    var previous = {
      id: 'tx_1', type: 'expense', amount: 11_000 / 89_000,
      inputCurrency: 'LBP_K', inputAmount: 11, date: '2024-02-29'
    };
    var fields = {
      sheetAmount: { value: String(savedInputAmount(previous)) },
      sheetCurrencyInput: { value: 'LBP_K' },
      sheetDate: { value: previous.date },
      sheetNote: { value: 'New note' },
      sheetEditingTxId: { value: previous.id }
    };
    var document = { getElementById: id => fields[id] };
    rememberTransactionBeingEdited(previous);
    writeTransactionChange = (id, expected, next) => { replacement = next; };
    commitVaultChange = async operation => { await operation(); return false; };
  `);
  await run('handleTxSubmit({ preventDefault() {} })');
  assert.equal(run('replacement.note'), 'New note');
  assert.equal(run('replacement.amount === previous.amount'), true);

  await run("fields.sheetAmount.value = '89'; handleTxSubmit({ preventDefault() {} });");
  assert.equal(run('replacement.amount'), 1);
});

test('waits for a restore transaction to commit and retains all stores on abort', async () => {
  const records = {
    transactions: [{ id: 'old-transaction' }],
    balances: [{ id: 'old-balance' }],
    settings: [{ key: 'preferences', dailyBudget: 10 }]
  };
  let fail = true;
  const database = {
    transaction(names, mode) {
      assert.deepEqual(Array.from(names), ['transactions', 'balances', 'settings']);
      assert.equal(mode, 'readwrite');
      const queued = [];
      const tx = {
        objectStore(name) {
          return {
            clear: () => queued.push(draft => { draft[name] = []; }),
            add: record => queued.push(draft => { draft[name].push(record); })
          };
        }
      };
      queueMicrotask(() => {
        const draft = structuredClone(records);
        queued.forEach(operation => operation(draft));
        if (fail) {
          tx.error = new Error('Simulated commit failure');
          tx.onabort();
          return;
        }
        Object.assign(records, draft);
        tx.oncomplete();
      });
      return tx;
    }
  };
  const run = loadTracker(database);
  const restore = () => run(`
    replaceVaultData(validateBackup({
      transactions: [{ id: 'tx_new', type: 'income', amount: 2.5, date: '2024-02-29' }]
    }))
  `);
  await assert.rejects(restore(), /Simulated commit failure/);
  assert.equal(records.transactions[0].id, 'old-transaction');
  assert.equal(records.balances[0].id, 'old-balance');
  assert.equal(records.settings[0].dailyBudget, 10);

  fail = false;
  await restore();
  assert.equal(records.transactions[0].id, 'tx_new');
  assert.equal(records.balances.length, 0);
  assert.equal(records.settings[0].dailyBudget, 50);
});
