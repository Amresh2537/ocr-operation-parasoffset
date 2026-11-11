// Export a read-only snapshot; this script never posts or updates records.
import { MongoClient } from 'mongodb';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
process.loadEnvFile('.env.local');
const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLocaleLowerCase('en-IN').replace(/\s+/g, ' ');
if (!company) throw new Error('TALLY_COMPANY_NAME is required.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, compressors: ['zlib'], serverSelectionTimeoutMS: 15000, socketTimeoutMS: 90000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  if (process.argv.includes('--coverage-only')) {
    const path = 'reports/dispatch-full-2026-11-11/snapshot.json';
    const snapshot = JSON.parse(await readFile(path, 'utf8'));
    snapshot.voucherCoverage = await db.collection('dispatch_documents').find({ companyKey: company }, { projection: { _id: 0, companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, documentState: 1, partyName: 1 }, maxTimeMS: 15000 }).toArray();
    snapshot.coverageCheckedAt = new Date().toISOString();
    await writeFile(path, JSON.stringify(snapshot, null, 2));
    console.log(JSON.stringify({ documents: snapshot.voucherCoverage.length, coverageCheckedAt: snapshot.coverageCheckedAt }));
    process.exitCode = 0;
  } else {
  const startedAt = new Date().toISOString();
  const fields = ['companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName', 'sourceLineIndex', 'itemName', 'description', 'quantity', 'unit', 'quantityText', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'poNumber', 'processingState', 'sourcePresent', 'flags', 'lastTechnicalError', 'ruleResult', 'erpTransactionId', 'evaluatedAt', 'verifiedAt', 'attemptId', 'updatedAt', 'reportOnly', 'syncMode'];
  const orderFields = ['id', 'jobCardNo', 'itemName', 'jobName', 'partyName', 'orderQty', 'dispatchQty', 'pendingQty', 'status'];
  const projection = Object.fromEntries([...fields, 'existingDispatch.id'].map(key => [key, 1]));
  const storedOrders = { $cond: [{ $gt: [{ $size: { $ifNull: ['$candidateOrders', []] } }, 0] }, '$candidateOrders', { $ifNull: ['$erpCandidates', []] }] };
  const printedJob = { $let: { vars: { match: { $regexFind: { input: { $convert: { input: '$jobReference', to: 'string', onNull: '', onError: '' } }, regex: '\\d+' } } }, in: { $convert: { input: '$$match.match', to: 'long', onNull: null, onError: null } } } };
  projection.storedCandidateCount = { $size: storedOrders };
  projection.candidateOrders = { $let: { vars: { job: printedJob, options: storedOrders }, in: { $map: {
    input: { $cond: [{ $ne: ['$$job', null] }, { $filter: { input: '$$options', as: 'order', cond: { $eq: [{ $convert: { input: '$$order.jobCardNo', to: 'long', onError: null, onNull: null } }, '$$job'] } } }, { $slice: ['$$options', 10] }] },
    as: 'order', in: Object.fromEntries(orderFields.map(field => [field, `$$order.${field}`])),
  } } } };
  const rows = [];
  const cursor = db.collection('dispatch_lines').aggregate([{ $match: { companyKey: company } }, { $project: projection }], { batchSize: 500, maxTimeMS: 20000 });
  for await (const row of cursor) {
    rows.push(row);
    if (rows.length % 500 === 0) console.log(JSON.stringify({ exportedLines: rows.length }));
  }
  rows.sort((a, b) => String(a.voucherDate || '').localeCompare(String(b.voucherDate || ''))
    || String(a.voucherGuid || '').localeCompare(String(b.voucherGuid || '')) || Number(a.sourceLineIndex || 0) - Number(b.sourceLineIndex || 0));
  const [documents, runs, policy] = await Promise.all([
    db.collection('dispatch_documents').aggregate([{ $match: { companyKey: company } }, { $group: { _id: '$voucherTypeName', count: { $sum: 1 }, firstDate: { $min: '$voucherDate' }, lastDate: { $max: '$voucherDate' } } }], { maxTimeMS: 15000 }).toArray(),
    db.collection('dispatch_push_runs').aggregate([{ $match: { 'actor.companyKey': company } }, { $project: { status: 1, cursor: 1, queueLength: { $size: { $ifNull: ['$queue', []] } }, totals: 1, lastResult: 1, startedAt: 1, updatedAt: 1 } }], { maxTimeMS: 15000 }).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { projection: { enabled: 1, companyKey: 1, updatedAt: 1 } }),
  ]);
  const counts = {}, blockers = {}, voucherGroups = new Map();
  for (const row of rows) {
    row.id = String(row._id); delete row._id;
    counts[row.processingState || 'UNKNOWN'] = (counts[row.processingState || 'UNKNOWN'] || 0) + 1;
    const key = JSON.stringify([row.companyKey, row.voucherGuid]);
    if (!voucherGroups.has(key)) voucherGroups.set(key, []);
    voucherGroups.get(key).push(row);
    for (const code of new Set((row.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity)).map(flag => flag.code))) {
      blockers[code] = (blockers[code] || 0) + 1;
    }
  }
  const done = row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
  const readyVouchers = [...voucherGroups.values()].filter(lines => lines.some(row => row.processingState === 'READY_TO_POST')
    && lines.every(row => done(row) || (row.processingState === 'READY_TO_POST' && row.sourcePresent === true && !row.attemptId && !(row.flags || []).some(flag => ['block', 'technical'].includes(flag.severity)))));
  const result = { startedAt, completedAt: new Date().toISOString(), company, source: 'MongoDB stored dispatch snapshots. ERP order/transaction snapshots are not fresh ERP verification.', databaseMutations: 0, erpWrites: 0,
    candidateScope: 'All stored candidates for the printed JOB. Without a JOB, up to 10 stored options are previewed. Stored candidate count preserves the original total; these are not newly verified ERP matches.',
    totals: { lines: rows.length, vouchers: voucherGroups.size, documents: documents.reduce((sum, row) => sum + row.count, 0), states: counts, blockerLines: blockers, readyVouchers: readyVouchers.length },
    documents, runs, policy, rows };
  await mkdir('reports/dispatch-full-2026-11-11', { recursive: true });
  await writeFile('reports/dispatch-full-2026-11-11/snapshot.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ startedAt, completedAt: result.completedAt, totals: result.totals, runs }, null, 2));
  }
} finally { await client.close(); }
