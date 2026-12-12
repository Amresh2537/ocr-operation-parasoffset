import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { dispatchListQuery } from '@/lib/dispatch-entry-list.mjs';
import { dispatchEntryPagePipeline } from '@/lib/dispatch-entry-page.mjs';
import { automaticDispatchHistoryStages } from '@/lib/dispatch-automatic-posting.mjs';
import { dispatchRegisterCountsPipeline, dispatchRegisterAnalytics, dispatchRecordedFilter, dispatchRecordedAnalytics } from '@/lib/dispatch-register-analytics.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const params = new URL(request.url).searchParams;
    const { filter, sort, page, pageSize } = dispatchListQuery(params);
    const recordedFilter = dispatchRecordedFilter(params);
    const historyStages = automaticDispatchHistoryStages(params);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal, collation: { locale: 'en', numericOrdering: true } };
    const db = await database({ ensureIndexes: false, interactive: true });
    const projection = Object.fromEntries(['attemptId', 'forceClosure', 'postingProvenance', 'sourceFingerprint', 'tallyJsonEvidence', 'tallyJsonImportId', 'invoiceBilling', 'tallyRecoEvidence', 'tallyRecoImportId', 'physicalUnit', 'detailedJsonEvidence', 'erpOrderEvidence', 'postingStatus', 'postingApproval', 'existingDocumentCandidates', 'invoiceContext', 'detailedJsonMapping', 'quantityRole', 'physicalQuantity', 'physicalQuantityCandidate', 'reviewHold', 'detailedSalesImportId', 'sourceKind', 'bridgeId', 'companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName', 'lineIdentity', 'sourceLineIndex', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'rate', 'amount', 'poNumber', 'jobReference', 'lotReference', 'serialReference', 'challanNo', 'linkedDnNos', 'processingState', 'sourcePresent', 'sourceAlterId', 'updatedAt', 'version', 'flags', 'ruleResult', 'candidateOrders', 'suggestedMatch', 'automaticMatch', 'evaluatedAt', 'overrides', 'reportOnly', 'syncMode', 'lastTechnicalError', 'proposedPayloads', 'existingDispatch', 'erpTransactions', 'verifiedAt', 'erpTransactionId', 'amendment.status', 'entryEdit.status', 'linkedInvoiceMatch'].map(field => [field, 1]));
    projection.clientAliasEvidence = 1;
    const readPage = page => db.collection('dispatch_lines').aggregate(dispatchEntryPagePipeline({ filter, sort, page, pageSize, projection, historyStages }), { ...readOptions, collation: { locale: 'en', numericOrdering: true } }).toArray();
    let [rows, counts, recordedCounts] = await Promise.all([
      () => readPage(page),
      () => db.collection('dispatch_lines').aggregate(dispatchRegisterCountsPipeline(filter, historyStages), readOptions).toArray(),
      () => db.collection('dispatch_lines').aggregate([{ $match: recordedFilter }, ...historyStages, { $group: { _id: '$processingState', count: { $sum: 1 } } }], readOptions).toArray(),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    const total = counts.reduce((sum, item) => sum + item.count, 0);
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(page, pages);
    if (currentPage !== page) {
      rows = total ? await scheduleMongoRead(() => readPage(currentPage), { priority: 'interactive', signal }) : [];
    }
    return Response.json({ rows: rows.map(({ _id, ...row }) => ({ id: String(_id), ...row, postingStatus: dispatchPostingStatus(row) })), total, analytics: dispatchRegisterAnalytics(counts), recorded: dispatchRecordedAnalytics(recordedCounts), page: currentPage, pageSize, pages, states: Object.fromEntries(counts.map(item => [item._id, item.count])) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
