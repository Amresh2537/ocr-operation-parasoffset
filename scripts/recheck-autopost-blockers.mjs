// Bounded diagnosis of examples from the 15 December auto-post review.
// Default reads saved evidence. --refresh re-evaluates eligible examples and
// saves fresh diagnostic state through the normal app path; never posts ERP.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { verifyLinkedNotes } = await import('../src/lib/dispatch-linked-notes.js');
const refresh = process.argv.includes('--refresh');
const vouchers = ['1641/2026-27', '1300/2026-27', '1328/2026-27', '2838/2026-27'];
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 30000 });
const report = { startedAt: new Date().toISOString(), refresh, erpWrites: 0, results: [] };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database');
  const rows = await db.collection('dispatch_lines').find({ companyKey, sourcePresent: true,
    voucherNumber: { $in: vouchers }, processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    jobReference: { $regex: '^\\d+$' }, serialReference: { $regex: '^\\d+$' },
    quantityRole: { $nin: ['charge_only', 'accounting_only'] },
    attemptId: { $in: [null] }, erpTransactionId: { $in: [null] },
  }, { maxTimeMS: 10000 }).sort({ voucherNumber: 1, sourceLineIndex: 1 }).limit(8).toArray();
  const actor = { type: 'system', source: 'user-requested-autopost-diagnosis', note: 'Fresh ERP checks only; no ERP posting requested by this diagnostic.' };
  for (const raw of rows) {
    const before = expandDispatchSources(raw);
    const result = { id: String(raw._id), voucher: before.voucherNumber, job: before.jobReference,
      serial: before.serialReference, quantity: before.quantity, before: dispatchPostingStatus(before) };
    try {
      let after = refresh ? await evaluateDispatchLine(db, raw._id, { actor, autoPost: false, strictDocument: true }) : before;
      if (refresh && !['POSTED', 'ALREADY_RECORDED'].includes(after.processingState)
        && !/delivery|^dn$/i.test(after.voucherTypeName || '') && after.linkedDnNos) {
        try {
          const verifiedLinkedDnPayloads = await verifyLinkedNotes(db, [after]);
          after = await evaluateDispatchLine(db, raw._id, { actor, autoPost: false, strictDocument: true,
            linkedDnQuantityVerified: true, verifiedLinkedDnPayloads });
        } catch (error) {
          result.deliveryVerification = { code: error.code, reason: String(error.message).slice(0, 1000) };
        }
      }
      result.state = after.processingState;
      result.after = dispatchPostingStatus(after);
      result.erpTransactionId = after.erpTransactionId;
      result.existingTransactionId = after.existingDispatch?.id;
    } catch (error) { result.error = { code: error.code, message: String(error.message).slice(0, 1000) }; }
    report.results.push(result);
    console.log(JSON.stringify(result));
  }
} catch (error) { report.error = { name: error.name, code: error.code, message: error.message }; process.exitCode = 1; }
finally {
  report.finishedAt = new Date().toISOString();
  await mkdir('output/autopost-blockers-2026-12-15', { recursive: true });
  await writeFile(`output/autopost-blockers-2026-12-15/${refresh ? 'refresh' : 'inspect'}-${Date.now()}.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  await client.close();
}
