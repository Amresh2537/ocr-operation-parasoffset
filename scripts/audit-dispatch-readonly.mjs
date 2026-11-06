// Read-only business-data audit. Never imports database initialization or write services.
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import { dispatchSequenceGaps } from '../src/lib/dispatch-pipeline.mjs';

for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const from = process.argv[2] || '2026-02-01';
const to = process.argv[3] || '2026-11-06';
if (![from, to].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value)) || from > to) throw new Error('Invalid audit dates');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 60000 });
const countBy = (rows, key) => Object.fromEntries([...Map.groupBy(rows, key)].map(([key, values]) => [key, values.length]));
const directory = `reports/dispatch-audit-${to}`;
const safeError = error => ({ name: error.name, code: error.code || null });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const scope = { voucherDate: { $gte: from, $lte: to } };
  const fields = ['companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName', 'lineIdentity', 'sourceLineIndex', 'itemName', 'description', 'quantity', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'processingState', 'sourcePresent', 'sourceAlterId', 'flags', 'ruleResult', 'reportOnly', 'syncMode', 'evaluatedAt', 'verifiedAt', 'erpTransactionId', 'existingDispatch', 'erpTransactions', 'proposedPayloads', 'overrides', 'attemptId', 'sourceUpdatedAt'];
  const projection = Object.fromEntries(fields.map(key => [key, 1]));
  const [documents, lines, audit, connections, runs, totals] = await Promise.all([
    db.collection('dispatch_documents').find(scope, { projection: { companyKey: 1, company: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, documentState: 1, sourceLineCount: { $size: { $ifNull: ['$lines', []] } }, sourceUpdatedAt: 1, alterId: 1 }, maxTimeMS: 30000 }).toArray(),
    db.collection('dispatch_lines').find(scope, { projection, maxTimeMS: 30000 }).toArray(),
    db.collection('dispatch_audit').find({ date: { $gte: from, $lte: to } }, { projection: { lineId: 1, outcome: 1, actor: 1, overrideApplied: 1, overrideField: 1, timestamp: 1, attemptId: 1, message: 1 }, maxTimeMS: 30000 }).toArray(),
    db.collection('dispatch_settings').find({ _id: /^tally:/ }, { projection: { _id: 0, bridgeId: 1, bridgeHealth: 1, lastSuccessfulSyncAt: 1, lastReconciliationAt: 1, consecutiveFailures: 1, watermark: 1, updatedAt: 1 }, maxTimeMS: 10000 }).toArray(),
    db.collection('dispatch_sync_runs').find({}, { projection: { _id: 0, syncId: 1, bridgeId: 1, status: 1, syncMode: 1, reportOnly: 1, startedAt: 1, completedAt: 1, evaluationCompletedAt: 1, documentsRecorded: 1, linesRecorded: 1, alreadyKnownDocuments: 1, staleDocuments: 1 }, maxTimeMS: 10000 }).sort({ startedAt: -1 }).limit(10).toArray(),
    db.collection('dispatch_documents').aggregate([{ $group: { _id: '$voucherTypeName', count: { $sum: 1 }, firstDate: { $min: '$voucherDate' }, lastDate: { $max: '$voucherDate' } } }], { maxTimeMS: 10000 }).toArray(),
  ]);
  const byAudit = Map.groupBy(audit, event => String(event.lineId));
  const active = lines.filter(row => row.sourcePresent === true);
  const completed = new Set(['POSTED', 'ALREADY_RECORDED']);
  const automaticActors = new Set(['system', 'maintenance', 'automatic-review', 'bridge']);
  const docKey = row => JSON.stringify([row.companyKey, row.voucherGuid]);
  const byDocument = Map.groupBy(lines, docKey);
  function classify(row) {
    const events = byAudit.get(String(row._id)) || [];
    const human = Boolean(Object.keys(row.overrides?.values || {}).length || row.overrides?.quantitySplits?.length || row.overrides?.confirmQuantityException)
      || events.some(event => event.overrideApplied || event.actor?.type === 'user');
    const automaticPosted = events.some(event => event.outcome === 'POSTED' && automaticActors.has(event.actor?.type));
    if (row.sourcePresent !== true) return 'inactive_source';
    if (row.processingState === 'POSTED') return human ? 'posted_with_human_history' : automaticPosted ? 'automatic_post_audited' : 'posted_automation_unproven';
    if (row.processingState === 'ALREADY_RECORDED') return 'already_in_erp_not_new_write';
    if (row.processingState === 'READY_TO_POST') return 'ready_not_written';
    if (row.processingState === 'REVIEW_REQUIRED') return 'manual_review';
    if (row.processingState === 'ERROR') return 'technical_error';
    return String(row.processingState || 'unknown').toLowerCase();
  }
  const sorted = [...lines].sort((a, b) => Number(!/delivery/i.test(a.voucherTypeName)) - Number(!/delivery/i.test(b.voucherTypeName)) || a.voucherDate.localeCompare(b.voucherDate) || a.voucherNumber.localeCompare(b.voucherNumber, 'en', { numeric: true }) || Number(a.sourceLineIndex || 0) - Number(b.sourceLineIndex || 0));
  const columns = ['id', 'category', 'voucherTypeName', 'voucherDate', 'voucherNumber', 'partyName', 'itemName', 'quantity', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'processingState', 'sourcePresent', 'reportOnly', 'syncMode', 'ruleResult', 'flags', 'verifiedAt', 'erpTransactionId'];
  const cell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const csv = rows => [columns.join(','), ...rows.map(row => columns.map(key => cell(key === 'id' ? row._id : key === 'category' ? classify(row) : key === 'flags' ? (row.flags || []).map(flag => `${flag.code}:${flag.severity}`).join('; ') : row[key])).join(','))].join('\r\n');
  const missingLines = documents.filter(doc => doc.sourceLineCount && !byDocument.has(docKey(doc))).map(doc => ({ type: doc.voucherTypeName, number: doc.voucherNumber, date: doc.voucherDate, sourceLines: doc.sourceLineCount }));
  const lineCountDifferences = documents.flatMap(doc => {
    const present = (byDocument.get(docKey(doc)) || []).filter(row => row.sourcePresent === true).length;
    return present !== doc.sourceLineCount ? [{ type: doc.voucherTypeName, number: doc.voucherNumber, date: doc.voucherDate, state: doc.documentState, sourceLines: doc.sourceLineCount, activeLines: present }] : [];
  });
  const summary = {
    checkedAt: new Date().toISOString(), from, to, scope: 'Received database records, read-only; complete Tally source coverage and current ERP accuracy require independent comparison.',
    localWriteConfiguration: { enabled: String(process.env.DISPATCH_WRITE_ENABLED || '').toLowerCase() === 'true', mode: process.env.ERP_DISPATCH_WRITE_MODE || 'legacy-batch', appliesTo: 'local environment only, hosted settings not established' },
    documents: documents.length, totalLines: lines.length, activeLines: active.length,
    documentsByType: countBy(documents, row => row.voucherTypeName),
    activeStates: countBy(active, row => row.processingState),
    activeCategories: countBy(active, classify),
    activeByTypeAndState: countBy(active, row => `${row.voucherTypeName} / ${row.processingState}`),
    activeByMonth: countBy(active, row => row.voucherDate.slice(0, 7)),
    activeModes: countBy(active, row => `${row.syncMode} / reportOnly=${row.reportOnly}`),
    flags: countBy(active.flatMap(row => (row.flags || []).map(flag => ({ code: flag.code, severity: flag.severity }))), flag => `${flag.code} / ${flag.severity}`),
    auditOutcomes: countBy(audit, row => `${row.outcome} / ${row.actor?.type || 'unknown'}`),
    completedWithoutVerificationTimestamp: active.filter(row => completed.has(row.processingState) && !row.verifiedAt).length,
    completedWithBlockingFlags: active.filter(row => completed.has(row.processingState) && row.flags?.some(flag => ['block', 'technical'].includes(flag.severity))).length,
    sourceChangedAfterPost: lines.filter(row => row.processingState === 'SOURCE_CHANGED_AFTER_POST').length,
    missingLines, lineCountDifferences, sourceCoverage: totals,
    sequenceGaps: dispatchSequenceGaps(documents), connections, recentRuns: runs,
  };
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}/summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(`${directory}/delivery-notes.csv`, csv(sorted.filter(row => /delivery/i.test(row.voucherTypeName))));
  await writeFile(`${directory}/invoices.csv`, csv(sorted.filter(row => !/delivery/i.test(row.voucherTypeName))));
  await writeFile(`${directory}/manual-review.csv`, csv(sorted.filter(row => row.sourcePresent === true && !completed.has(row.processingState))));
  // Selected data only: no tokens, connection strings, full source XML, or request headers.
  await writeFile(`${directory}/records.json`, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(JSON.stringify({ ...summary, sequenceGaps: summary.sequenceGaps.map(series => ({ ...series, gaps: series.gaps.slice(0, 5) })), recentRuns: runs.slice(0, 3) }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ failure: safeError(error) }));
  process.exitCode = 1;
} finally { await client.close(); }
