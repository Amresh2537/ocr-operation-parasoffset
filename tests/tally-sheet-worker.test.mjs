import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = (await readFile(new URL('../scripts/sync-tally-sheet.mjs', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm, '')
  .replace("(await import('../src/lib/tally-google-client.js'))", '({ tallySheetsClient })');

async function runWorker({ failConnect = false, failAuth = false, previousErrors = [], read = {} } = {}) {
  const handlers = {}, updates = [], delays = [];
  let connections = 0, authCalls = 0, closed = false, readOptions;
  const previous = { cursorKey: 'previous-key', summary: { sourceErrors: previousErrors } };
  const collection = {
    findOne: async () => previous,
    find: () => ({ toArray: async () => [] }),
    updateOne: async (_filter, update) => { updates.push(update.$set); },
  };
  const context = {
    process: { argv: ['node', 'sync', '--spreadsheet=spreadsheet-123', '--apply', '--watch'], pid: 42,
      env: { MONGODB_DB: 'parasoffset', TALLY_COMPANY_NAME: 'PARAS' }, on: (name, callback) => { handlers[name] = callback; } },
    MongoClient: class {
      db() { return { collection: () => collection }; }
      async connect() { if (++connections === 1 && failConnect) throw Error('Database temporarily offline'); }
      async close() { closed = true; }
    },
    tallySheetsClient: async () => { if (++authCalls === 1 && failAuth) throw Error('Google temporarily unavailable'); return {}; },
    readTallySheet: async (_sheets, _id, _saved, options) => {
      readOptions = options;
      handlers.SIGTERM();
      return { bundles: [], bundleErrors: [], remaining: 0, unchanged: 0, scannedStateRows: 0, detailRows: 0, cursorKey: 'next-key', ...read };
    },
    storeSheetBundle: async () => ({ status: 'MATCHED' }),
    mkdir: async () => {}, writeFile: async () => {}, hostname: () => 'test-host', norm: value => value.toLowerCase(),
    console: { log() {} },
    setTimeout: (callback, delay) => { delays.push(delay); assert.ok(delays.length < 3); queueMicrotask(callback); return 1; },
    clearTimeout() {},
  };
  await runInNewContext(`(async () => { ${source}\n })()`, context);
  return { updates, delays, connections, authCalls, closed, readOptions };
}

for (const failure of ['failConnect', 'failAuth']) {
  test(`watch worker retries startup ${failure} and completes without a process restart`, async () => {
    const result = await runWorker({ [failure]: true });
    assert.equal(result.connections, 2);
    assert.deepEqual(result.delays, [60000]);
    assert.equal(result.updates[0].status, 'ERROR');
    assert.match(result.updates[0].lastError, /temporarily/);
    assert.equal(result.updates.at(-1).status, 'IDLE');
    assert.equal(result.updates.at(-1).lastError, null);
    assert.equal(result.updates.at(-1).cursorKey, 'next-key');
    assert.equal(result.readOptions.afterKey, 'previous-key');
    assert.equal(result.closed, true);
  });
}

test('a clean later batch keeps earlier invalid vouchers visible until successfully revalidated', async () => {
  const error = { key: 'invalid', status: 'SOURCE_INVALID', reason: 'Duplicate header' };
  const retained = await runWorker({ previousErrors: [error] });
  assert.equal(retained.updates.at(-1).status, 'SOURCE_REVIEW');
  assert.equal(retained.updates.at(-1).summary.sourceErrors[0].key, 'invalid');
  const repaired = await runWorker({ previousErrors: [error], read: {
    bundles: [{ key: 'invalid', companyKey: 'paras', voucherDate: '2026-12-05', excludedSourceRows: 0 }],
  } });
  assert.equal(repaired.updates.at(-1).status, 'IDLE');
  assert.equal(repaired.updates.at(-1).summary.sourceErrors.length, 0);
});
