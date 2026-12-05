// --plan is the default. --apply imports source only; never posts to ERP.
import './lib/server-runtime.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { hostname } from 'node:os';
import { tableRecords, readSheetState, changedSheetKeys, sheetBundle, planSheetVoucher, norm } from '../src/lib/tally-sheet-sync.mjs';
import { readTallySheet } from '../src/lib/tally-sheet-reader.mjs';
import { loadSheetTargets, storeSheetBundle } from '../src/lib/tally-sheet-store.mjs';
const option = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const spreadsheetId = option('spreadsheet') || process.env.TALLY_SPREADSHEET_ID;
const snapshotFile = option('snapshot'), apply = process.argv.includes('--apply'), watch = process.argv.includes('--watch');
const limit = Number(option('limit') || (snapshotFile ? 5000 : 20));
const intervalMs = Number(option('interval-ms') || process.env.TALLY_SHEET_SYNC_INTERVAL_MS || 14400000);
if (!spreadsheetId || !/^[\w-]{10,}$/.test(spreadsheetId) || process.env.MONGODB_DB !== 'parasoffset') throw Error('Valid Sheet ID and parasoffset database required');
if (!Number.isInteger(limit) || limit < 1 || limit > (snapshotFile ? 5000 : 100) || !Number.isSafeInteger(intervalMs) || intervalMs < 60000 || intervalMs > 2147483647) throw Error('Invalid Sheet sync limits');
if (watch && (snapshotFile || !apply)) throw Error('Watch mode requires --apply and live Sheets');
const company = norm(process.env.TALLY_COMPANY_NAME);
if (!company) throw Error('TALLY_COMPANY_NAME is required');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000 });
let stopped = false, wake;
const stop = () => { stopped = true; wake?.(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
const directory = 'output/tally-sheet-sync-20261121';
const log = value => console.log(JSON.stringify(value));
try {
  const db = client.db(process.env.MONGODB_DB);
  await mkdir(directory, { recursive: true });
  let cycles = 0;
  do {
    let remaining = 0;
    let nextDelayMs = intervalMs;
    try {
      await client.connect();
      const sheets = snapshotFile ? null : await (await import('../src/lib/tally-google-client.js')).tallySheetsClient();
      const previousWorker = apply ? await db.collection('tally_sheet_sync_workers').findOne({ _id: spreadsheetId },
        { projection: { cursorKey: 1, 'summary.sourceErrors': 1 }, maxTimeMS: 15000 }) : null;
      const receipts = await db.collection('tally_sheet_sync_state').find({ spreadsheetId }, { projection: { sourceKey: 1, sha256: 1, alterId: 1 }, maxTimeMS: 15000 }).toArray();
      if (apply) await db.collection('tally_sheet_sync_workers').updateOne({ _id: spreadsheetId },
        { $set: { status: 'SYNCING', pid: process.pid, hostname: hostname(), heartbeatAt: new Date(), intervalMs, lastError: null } }, { upsert: true });
      const saved = new Map(receipts.map(row => [row.sourceKey, row]));
      let read;
      if (snapshotFile) {
        const snapshot = JSON.parse(await readFile(snapshotFile, 'utf8'));
        if (!snapshot.stable || snapshot.spreadsheetId !== spreadsheetId) throw Error('Snapshot is not a stable read of the configured Sheet');
        const tables = Object.fromEntries(Object.entries(snapshot.tabs).map(([name, tab]) => [name, tableRecords(name, tab.header, tab.rows)]));
        const states = readSheetState(tables._SyncState), changed = changedSheetKeys(states, saved);
        read = { bundles: changed.slice(0, limit).map(key => sheetBundle(key, tables, states.get(key))),
          remaining: Math.max(0, changed.length - limit), unchanged: states.size - changed.length, scannedStateRows: states.size,
          detailRows: Object.entries(tables).filter(([name]) => name !== '_SyncState').reduce((sum, [, rows]) => sum + rows.length, 0) };
      } else read = await readTallySheet(sheets, spreadsheetId, saved, { limit, isolateInvalid: true, afterKey: previousWorker?.cursorKey });
      for (const bundle of read.bundles) {
        if (bundle.companyKey !== company || bundle.voucherDate < '2026-04-01') throw Error('Sheet company or document period differs from configured Dispatch scope');
        bundle.spreadsheetId = spreadsheetId; bundle.readAt = new Date().toISOString();
      }
      const [documents, rows] = apply ? [null, null] : await loadSheetTargets(db, company);
      const results = [];
      for (let offset = 0; offset < read.bundles.length; offset += apply ? 3 : 1) {
        if (stopped) break;
        if (apply) {
          // Only independent source transactions run concurrently. No ERP
          // transport is imported and existing document locks remain binding.
          const settled = await Promise.allSettled(read.bundles.slice(offset, offset + 3).map(bundle => storeSheetBundle(client, db, bundle)));
          for (const outcome of settled) if (outcome.status === 'fulfilled') results.push(outcome.value);
          const failed = settled.find(outcome => outcome.status === 'rejected');
          if (failed) throw failed.reason;
        }
        else {
          const bundle = read.bundles[offset];
          const plan = planSheetVoucher(bundle, documents, rows);
          results.push({ key: bundle.key, voucher: bundle.voucher.Number, status: plan.status, reason: plan.reason,
            mappedVoucherGuid: plan.document?.voucherGuid || null,
            newRows: plan.lines.filter(line => !line.row).length, changedRows: plan.lines.filter(line => line.changes.length).length,
            protectedRows: plan.lines.filter(line => line.protected).length, conflictRows: plan.lines.filter(line => line.conflicts.length).length,
            conflicts: plan.lines.flatMap(line => line.conflicts.map(conflict => ({ itemLine: line.incoming.index + 1, ...conflict }))) });
        }
      }
      remaining = read.remaining + read.bundles.length - results.length + results.filter(result => result.status === 'BUSY').length;
      // Retain errors from earlier batches until that voucher validates again.
      const knownErrors = new Map((previousWorker?.summary?.sourceErrors || []).map(error => [error.key, error]));
      for (const bundle of read.bundles) knownErrors.delete(bundle.key);
      for (const error of read.bundleErrors || []) knownErrors.set(error.key, error);
      const sourceErrors = [...knownErrors.values()];
      const statuses = {}; for (const result of [...results, ...sourceErrors]) statuses[result.status] = (statuses[result.status] || 0) + 1;
      const report = { checkedAt: new Date().toISOString(), spreadsheetId, apply, cycle: ++cycles,
        scannedStateRows: read.scannedStateRows, detailRows: read.detailRows, unchanged: read.unchanged, remaining, absentCompletedKeys: read.absentCompletedKeys || 0,
        excludedSourceRows: read.bundles.reduce((sum, bundle) => sum + bundle.excludedSourceRows, 0),
        statuses, changedRows: results.reduce((sum, row) => sum + (row.changedRows || 0), 0),
        newRows: results.reduce((sum, row) => sum + (row.newRows || 0), 0),
        conflictRows: results.reduce((sum, row) => sum + (row.conflictRows || 0), 0),
        protectedRows: results.reduce((sum, row) => sum + (row.protectedRows || 0), 0), erpWrites: 0, sourceErrors, results };
      await writeFile(`${directory}/${apply ? 'last-sync' : 'read-only-plan'}.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
      const { results: ignored, ...summary } = report; void ignored;
      if (apply) await db.collection('tally_sheet_sync_workers').updateOne({ _id: spreadsheetId },
        { $set: { status: sourceErrors.length ? 'SOURCE_REVIEW' : 'IDLE', pid: process.pid, heartbeatAt: new Date(), lastCompletedAt: new Date(), summary, cursorKey: read.cursorKey || null,
          lastError: sourceErrors.length ? `${sourceErrors.length} invalid source voucher(s); see summary.sourceErrors` : null } });
      log({ event: 'tally_sheet_sync', ...summary });
    } catch (error) {
      nextDelayMs = Math.min(intervalMs, 60000);
      const message = String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]').slice(0, 500);
      log({ event: 'tally_sheet_sync_error', name: error.name, code: error.code || error.response?.status || null,
        message });
      if (apply) await db.collection('tally_sheet_sync_workers').updateOne({ _id: spreadsheetId },
        { $set: { status: 'ERROR', pid: process.pid, hostname: hostname(), heartbeatAt: new Date(), lastError: message } }, { upsert: true }).catch(() => {});
      if (!watch) { process.exitCode = 1; break; }
    }
    if (watch && !stopped) await new Promise(resolve => { const timer = setTimeout(resolve, remaining ? 10000 : nextDelayMs); wake = () => { clearTimeout(timer); resolve(); }; });
  } while (watch && !stopped);
} finally {
  await client.close();
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) await (await globalThis[key]?.catch(() => null))?.close();
}
