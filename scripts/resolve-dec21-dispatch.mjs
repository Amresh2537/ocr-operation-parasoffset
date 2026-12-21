import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { receivedPushPreview, startReceivedPush, stepReceivedPush } = await import('../src/lib/dispatch-received-push.js');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, maxPoolSize: 4 });
const actor = { type: 'mcp', userId: 'codex-explicit-user-request-2026-12-21', displayName: 'Codex executing explicit user repair request' };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!companyKey || !process.argv.includes('--apply')) throw Error('Exact company and --apply required.');
  const ruleId = 'jai-santoshi-waste-paper-non-job';
  const rule = await db.collection('dispatch_standing_instructions').findOne({ companyKey, ruleId });
  if (!rule) throw Error('Expected existing client instruction missing.');
  if (rule.mode !== 'enforced') {
    const saved = await saveStandingInstruction(db, { companyKey, ruleId, version: rule.version, active: true, mode: 'enforced',
      instruction: 'Treat Waste Paper standalone sales invoices for this client as non-job sales without production JC/S.No or order quota. Preserve source quantity, billing, identity, duplicate and linked-document checks.',
      match: 'all', conditions: [{ target: 'source', field: 'partyName', operator: 'equals', value: 'JAI SANTOSHI MATA WASTE PAPERS' },
        { target: 'source', field: 'itemName', operator: 'equals', value: 'Waste Paper' }],
      actions: [{ kind: 'non_job_dispatch', partyName: 'JAI SANTOSHI MATA WASTE PAPERS', itemName: 'Waste Paper' }],
      note: 'Explicit user request to fix the live saved-rule issue; replace guidance with the implemented non-job action. No source, quantity or ERP writes.' }, actor);
    console.log(JSON.stringify({ rule: saved }));
  }
  if (process.argv.includes('--post')) {
    const key = 'user-requested-dec21-link-and-waste-repair';
    const scope = { companyKey,
      $or: [{ voucherNumber: { $in: ['2918/2026-27', 'POPL/1588/26-27'] } }, { partyName: 'JAI SANTOSHI MATA WASTE PAPERS' }] };
    const preview = await receivedPushPreview(db, { scope });
    if (preview.queue.length > 40) throw Error('Unexpected queue scope; no worker started.');
    let run = await startReceivedPush(db, actor, { key, scope });
    if (run.totalVouchers > 40) throw Error('Unexpected saved queue scope; no worker step started.');
    console.log(JSON.stringify({ queue: run }));
    while (run?.status === 'RUNNING') {
      run = await stepReceivedPush(db, run.runId, key);
      console.log(JSON.stringify({ queue: run }));
    }
    console.log(JSON.stringify({ finished: true, run }));
    process.exitCode = run?.status === 'COMPLETED' ? 0 : 1;
  } else {
  const rows = await db.collection('dispatch_lines').find({ companyKey, sourcePresent: true,
    processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    $or: [{ voucherNumber: { $in: ['2918/2026-27', 'POPL/1588/26-27'] } }, { partyName: 'JAI SANTOSHI MATA WASTE PAPERS' }],
  }).sort({ voucherTypeName: 1, voucherDate: -1 }).toArray();
  for (const row of rows) {
    if (row.attemptId || row.erpTransactionId) continue;
    try {
      const result = await evaluateDispatchLine(db, row._id, { actor, autoPost: false, strictDocument: true });
      console.log(JSON.stringify({ number: row.voucherNumber, id: row._id, state: result.processingState,
        inferredDn: result.linkedInvoiceMatch?.inferredDnNo,
        flags: result.flags?.filter(flag => ['block','technical'].includes(flag.severity)),
        payloads: result.proposedPayloads?.map(payload => ({ type: payload.dispatchType, qty: payload.dispatchQty, effective: payload.effectiveQty })) }));
    } catch (error) { console.log(JSON.stringify({ number: row.voucherNumber, error: error.message })); }
  }
  }
} finally { await client.close(); }
