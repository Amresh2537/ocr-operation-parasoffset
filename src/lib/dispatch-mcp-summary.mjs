import { dispatchListQuery, dispatchPendingStates } from './dispatch-entry-list.mjs';
import { dispatchRegisterCountsPipeline, dispatchRegisterAnalytics } from './dispatch-register-analytics.mjs';
import { dispatchProgressFrom } from './dispatch-progress.mjs';

export function dispatchMcpSourceCounts(counts) {
  const count = state => {
    const row = counts.find(row => row._id === state);
    return (row?.count || 0) - (dispatchPendingStates.includes(state) ? row?.chargeCount || 0 : 0);
  };
  const analytics = dispatchRegisterAnalytics(counts);
  return { ...analytics, posted: count('POSTED'), alreadyRecorded: count('ALREADY_RECORDED'), pending: counts.filter(row => dispatchPendingStates.includes(row._id)).reduce((n, row) => n + count(row._id), 0), failed: count('ERROR'), blocked: analytics.held, verificationRequired: count('VERIFICATION_REQUIRED') + count('POSTING'), duplicateRowsSkipped: count('ALREADY_RECORDED') };
}

export async function dispatchMcpPostingSummary(db, input, readErp) {
  const params = new URLSearchParams(Object.entries({ ...input, client: input.buyer || '', view: 'entries' }).filter(([, value]) => value !== undefined));
  const { filter } = dispatchListQuery(params);
  const from = input.from && input.from > dispatchProgressFrom ? input.from : dispatchProgressFrom;
  const result = { asOf: new Date().toISOString(), scope: { from, to: input.to || null, buyer: input.buyer || null, job: input.job || null }, source: null, erp: null,
    notes: ['Application counts are item rows. Live ERP totals are transactions recorded by any source.', 'Pending, blocked and failed overlap. Already-recorded rows are duplicate writes prevented, not proof of unwanted duplicate ERP transactions.'] };
  const [source, erp] = await Promise.allSettled([
    db.collection('dispatch_lines').aggregate(dispatchRegisterCountsPipeline(filter), { maxTimeMS: 8000 }).toArray(),
    readErp({ fromDate: from, ...(input.to ? { toDate: input.to } : {}), ...(input.buyer ? { partyName: input.buyer } : {}), ...(input.job ? { jobCardNo: input.job } : {}) }, { signal: AbortSignal.timeout(12000) }),
  ]);
  result.source = source.status === 'fulfilled' ? { status: 'available', ...dispatchMcpSourceCounts(source.value) } : { status: 'unavailable', reasonCode: 'DATABASE_COUNTS_UNAVAILABLE', message: 'Application counts could not be read. ERP results are reported separately.' };
  if (erp.status === 'fulfilled') {
    // Some ERP filters are partial matches; reapply exact JOB/date constraints.
    const rows = erp.value.filter(tx => (!input.job || Number(tx.jobCardNo) === Number(input.job))
      && String(tx.dispatchDate || '').slice(0, 10) >= from && (!input.to || String(tx.dispatchDate).slice(0, 10) <= input.to)
      && (!input.buyer || String(tx.partyName || '').toLowerCase().includes(input.buyer.trim().toLowerCase())));
    const byType = {}, duplicates = new Map();
    for (const tx of rows) {
      const type = tx.dispatchType || 'Unknown'; byType[type] = (byType[type] || 0) + 1;
      const key = JSON.stringify([type, tx.dispatchDate, tx.challanNo, tx.invoiceNo, tx.dnNo, tx.jobCardNo, tx.itemName, tx.dispatchQty]);
      const ids = duplicates.get(key) || []; ids.push(tx.id); duplicates.set(key, ids);
    }
    const duplicateGroups = [...duplicates.values()].filter(ids => ids.length > 1);
    result.erp = { status: 'available', totalTransactions: rows.length, byType, possibleDuplicateGroups: duplicateGroups.length, possibleDuplicateTransactionIds: duplicateGroups.slice(0, 10), fetchedAt: new Date().toISOString() };
    if (duplicateGroups.length) result.notes.push('Possible duplicate ERP groups need review; identical-looking splits can be legitimate. No records were changed.');
  } else result.erp = { status: 'unavailable', totalTransactions: null, reasonCode: erp.reason?.code || 'ERP_COUNTS_UNAVAILABLE', message: 'Live ERP totals could not be verified within this request. Use the application counts above as saved status only; do not describe them as fresh ERP verification.' };
  return result;
}
