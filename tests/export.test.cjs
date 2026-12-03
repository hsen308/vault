const assert = require('node:assert/strict');
const { Blob, File } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function loadExport(navigator = {}) {
  const elements = new Map();
  const objects = new Map();
  let nextURL = 0;
  const tx = { id: 'tx_1', type: 'expense', amount: 2, note: '=SUM(2)', date: '2025-03-01' };
  const snapshot = { settings: { key: 'settings', dailyBudget: 50 }, balances: [], transactions: [tx] };
  const context = vm.createContext({
    window: { addEventListener() {} },
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, {
          hidden: true,
          removeAttribute(name) { delete this[name]; },
          focus() {},
          select() {},
          setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
        });
        return elements.get(id);
      }
    },
    navigator, Blob, File, snapshot,
    URL: {
      createObjectURL(blob) {
        const url = 'blob:' + (++nextURL);
        objects.set(url, blob);
        return url;
      },
      revokeObjectURL(url) { objects.delete(url); }
    }
  });
  vm.runInContext(source, context);
  vm.runInContext('readVaultSnapshot = async () => snapshot', context);
  return { elements, objects, run: code => vm.runInContext(code, context) };
}

test('prepares a downloadable JSON backup and selectable text without file sharing', async () => {
  const { elements, objects, run } = loadExport();
  await run("prepareVaultExport('json')");
  const link = elements.get('exportDownload');
  const backup = JSON.parse(await objects.get(link.href).text());
  assert.match(link.download, /^vault_analytics_\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(backup.version, '2.0.0');
  assert.deepEqual(backup.settings, { dailyBudget: 50 });
  assert.equal(backup.transactions[0].id, 'tx_1');
  assert.ok(Array.isArray(backup.balances));
  assert.equal(elements.get('exportText').value, await objects.get(link.href).text());
  assert.equal(elements.get('exportShare').hidden, true);
});

test('shares the prepared JSON file from its own click and keeps fallbacks on cancellation', async () => {
  let sharedFile;
  const { elements, run } = loadExport({
    canShare: ({ files }) => files[0].type === 'text/plain',
    share: ({ files }) => {
      sharedFile = files[0];
      return Promise.reject({ name: 'AbortError' });
    }
  });
  await run("prepareVaultExport('json')");
  assert.equal(sharedFile, undefined);
  assert.equal(elements.get('exportShare').hidden, false);
  const sharing = run('shareVaultExport()');
  assert.match(sharedFile.name, /\.json$/);
  assert.equal(sharedFile.type, 'text/plain');
  assert.equal(JSON.parse(await sharedFile.text()).transactions[0].id, 'tx_1');
  await sharing;
  assert.match(elements.get('exportStatus').textContent, /cancelled/i);
  assert.equal(elements.get('exportActions').hidden, false);
});

test('replaces the previous file with a UTF-8 CSV and releases its URL on cleanup', async () => {
  const { elements, objects, run } = loadExport();
  await run("prepareVaultExport('json')");
  const oldURL = elements.get('exportDownload').href;
  await run("prepareVaultExport('csv')");
  const link = elements.get('exportDownload');
  const bytes = Buffer.from(await objects.get(link.href).arrayBuffer());
  assert.equal(objects.has(oldURL), false);
  assert.match(link.download, /\.csv$/);
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
  assert.match(bytes.toString('utf8'), /"ID","Type","Amount","Currency"/);
  assert.match(bytes.toString('utf8'), /"'=SUM\(2\)"/);
  run('clearVaultExport()');
  assert.equal(objects.size, 0);
  assert.equal(elements.get('exportActions').hidden, true);
  assert.equal(elements.get('exportText').value, '');
});

test('discarding the export during a read leaves the panel empty when the read finishes', async () => {
  const { elements, objects, run } = loadExport();
  run('var finishRead; readVaultSnapshot = () => new Promise(resolve => { finishRead = resolve; })');
  const pending = run("prepareVaultExport('json')");
  run('clearVaultExport(); finishRead(snapshot)');
  await pending;
  assert.equal(objects.size, 0);
  assert.equal(elements.get('exportActions').hidden, true);
  assert.equal(elements.get('exportStatus').textContent, '');
});

test('reveals and selects the full export when clipboard access fails', async () => {
  const { elements, run } = loadExport({
    clipboard: { writeText: async () => { throw new Error('Permission denied'); } }
  });
  await run("prepareVaultExport('json')");
  await run('copyVaultExport()');
  const text = elements.get('exportText');
  assert.equal(elements.get('exportTextOptions').open, true);
  assert.equal(text.selectionStart, 0);
  assert.equal(text.selectionEnd, text.value.length);
  assert.equal(JSON.parse(text.value).transactions[0].id, 'tx_1');
  assert.match(elements.get('exportStatus').textContent, /manually/);
});
