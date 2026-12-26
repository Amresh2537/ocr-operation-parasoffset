import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { dispatchPostingStatus } from './dispatch-posting-status.mjs';
import { fiscalStart, fmsEntriesForDispatchSource } from './dispatch-fiscal-year.mjs';

export const missingReportLimit = 50000;
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
const text = value => String(value ?? '');
const fy = date => { const start = fiscalStart(date); return start ? `${start}-${String(start + 1).slice(-2)}` : ''; };
const timestamp = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : '';

export function missingReportInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Enter report filters.');
  const { from, to, type = 'both', parties = [], details = false, download = false, page = 1 } = input;
  for (const date of [from, to]) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail('Enter valid From and To dates.');
  }
  if (from > to) fail('From date must be on or before To date.');
  if (!['both', 'invoice', 'delivery'].includes(type)) fail('Choose invoices, delivery notes or both.');
  if (!Array.isArray(parties) || parties.length > 5000 || parties.some(name => typeof name !== 'string' || !name.trim() || name.length > 300)) fail('Select valid client names.');
  if (typeof details !== 'boolean' || typeof download !== 'boolean' || !Number.isSafeInteger(page) || page < 1 || page > 100000) fail('Invalid report options.');
  return { from, to, type, parties: [...new Set(parties)], details, download, page };
}

export function missingReportFilter({ from, to, parties, type = 'both' }) {
  const delivery = { $or: [{ voucherTypeName: { $regex: 'delivery|^dn$', $options: 'i' } }, { dispatchType: 'Delivery Note' }] };
  // This report deliberately has no current-year floor. Do not change worker scope.
  return { voucherDate: { $gte: from, $lte: to }, sourcePresent: { $ne: false },
    processingState: { $nin: ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL'] },
    ...(parties.length ? { partyName: { $in: parties } } : {}),
    ...(type === 'delivery' ? delivery : type === 'invoice' ? { $nor: [delivery] } : {}) };
}

export const missingReportProjection = Object.fromEntries([
  'companyKey', 'company', 'voucherGuid', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName',
  'lineIdentity', 'sourceLineIndex', 'sourceFingerprint', 'sourceAlterId', 'version', 'sourcePresent',
  'quantityRole', 'itemName', 'itemCode', 'description', 'quantity', 'quantityText', 'physicalQuantity', 'unit', 'rate', 'amount',
  'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'poNumber', 'lotReference', 'dispatchDocumentNumber',
  'dispatchType', 'invoiceNo', 'deliveryNoteNo', 'dnNo', 'erpChallanNo',
  'overrides', 'linkedInvoiceMatch', 'automaticMatch', 'suggestedMatch', 'existingDispatch', 'erpTransactions',
  'erpTransactionId', 'existingDocumentCandidates', 'processingState', 'manualSubmission', 'attemptId', 'flags',
  'lastTechnicalError', 'evaluatedAt', 'verifiedAt', 'postingStatus', 'forceClosure', 'reviewHold', 'invoiceContext',
  'detailedSalesImportId', 'detailedJsonMapping', 'tallySheetPendingReconciliation', 'tallySheetEvidence', 'tallyJsonEvidence', 'invoiceBilling',
  'tallyRecoEvidence', 'detailedJsonEvidence', 'erpOrderEvidence', 'entryEdit', 'amendment',
].map(key => [key, 1]));

export function missingReportLineState(row) {
  if (['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState)
    || ['PENDING', 'SUBMITTING'].includes(row.manualSubmission?.status)
    || [row.entryEdit?.status, row.amendment?.status].includes('VERIFICATION_REQUIRED')) return 'Verification pending';
  if (['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) return 'Entered';
  // A cached match, a reviewer closure, or a failed read cannot prove absence.
  if (row.erpTransactionId || row.existingDispatch?.id || row.existingDocumentCandidates?.length
    || row.erpTransactions?.length || row.attemptId || row.lastTechnicalError
    || row.flags?.some(flag => ['block', 'technical'].includes(flag.severity))
    || ['FORCE_CLOSED', 'REJECTED', 'SOURCE_CHANGED_AFTER_POST', 'ERROR'].includes(row.processingState)) return 'Check required';
  if (row.processingState === 'READY_TO_POST' && timestamp(row.evaluatedAt)
    && dispatchPostingStatus(row).state === 'QUEUED') return 'Not entered';
  return 'Check required';
}

function reportJobMapping(row, effective) {
  const proof = row.overrides?.previousYearJob;
  // Reuse the posting reader's source-binding checks without making an ERP write.
  const previous = proof && fmsEntriesForDispatchSource([{ id: proof.entryId, jobCardId: proof.jobCardId,
    jobNo: proof.jobNo, serialNumber: proof.serialNumber, date: proof.date, itemName: proof.itemName,
    partyName: proof.partyName, itemCode: proof.itemCode }], effective)[0];
  const job = row.overrides?.values?.jobCardNo || previous?.jobNo || row.automaticMatch?.jobCardNo || row.existingDispatch?.jobCardNo || '';
  const sameJob = other => /^\d+$/.test(text(job)) && Number(job) > 0 && Number(other) === Number(job);
  // A JC correction must not inherit a serial from an unrelated existing job.
  const serial = row.overrides?.values?.serialReference
    ?? (sameJob(previous?.jobNo) ? previous.serialNumber : undefined)
    ?? (sameJob(row.automaticMatch?.jobCardNo) ? row.automaticMatch.serialNumber ?? row.automaticMatch.serialReference : undefined)
    ?? (sameJob(row.existingDispatch?.jobCardNo) ? row.existingDispatch.serialNumber ?? row.existingDispatch.serialReference : undefined)
    ?? (sameJob(row.jobReference) ? row.serialReference : undefined) ?? '';
  return { job, serial, year: previous && sameJob(previous.jobNo) && Number(serial) === Number(previous.serialNumber) ? fy(previous.date) : '' };
}

export function buildMissingReport(rows, options, liveChecks) {
  const documents = new Map();
  for (const row of rows) {
    const effective = effectiveDispatchSource(row);
    const identity = dispatchDocumentIdentity(effective);
    if (options.type !== 'both' && identity.delivery !== (options.type === 'delivery')) continue;
    const key = JSON.stringify([row.companyKey, row.voucherGuid || row._id || row.id]);
    if (!documents.has(key)) documents.set(key, { company: row.company || row.companyKey || '', companyKey: row.companyKey || '',
      documentId: row.voucherGuid || text(row._id || row.id), client: row.partyName || '',
      type: identity.delivery ? 'Delivery note' : 'Invoice', number: identity.documentNumber,
      date: row.voucherDate, financialYear: fy(row.voucherDate), lines: [] });
    const fresh = liveChecks?.get(text(row._id || row.id));
    if (liveChecks && row.quantityRole !== 'charge_only' && !fresh) throw new Error('An item was not included in the fresh ERP comparison.');
    const state = row.quantityRole === 'charge_only' ? 'Context only' : fresh?.state || missingReportLineState(row);
    const status = dispatchPostingStatus(row);
    const mapping = reportJobMapping(row, effective);
    const checkedAt = fresh?.checkedAt || [timestamp(row.verifiedAt), timestamp(row.evaluatedAt)].filter(Boolean).sort().at(-1) || '';
    const reason = fresh?.reason || (state === 'Verification pending' && status.state !== 'VERIFYING'
      ? 'A previous ERP change is awaiting verification. Verify its saved result before another submission.' : status.reason || status.title);
    documents.get(key).lines.push({ id: text(row._id || row.id), lineIdentity: row.lineIdentity || '',
      fingerprint: row.sourceFingerprint || '', version: row.version ?? '', sourceLineIndex: row.sourceLineIndex ?? '',
      role: row.quantityRole || '', state, reason,
      checkedAt, item: effective.itemName || '', description: effective.description || '',
      itemCode: effective.itemCode || '', quantity: effective.quantity ?? '', unit: effective.unit || '',
      physicalQuantity: effective.physicalQuantity ?? '', rate: effective.rate ?? '', amount: effective.amount ?? '',
      challan: effective.challanNo || '', linkedDnNos: effective.linkedDnNos || '', poNumber: effective.poNumber || '',
      lotReference: effective.lotReference || '', sourceJob: row.jobReference || '', sourceSerial: row.serialReference || '',
      invoiceTotal: identity.delivery ? '' : row.invoiceContext?.invoiceTotal ?? '',
      buyerGstin: row.invoiceContext?.buyerGstin || '', consignee: row.invoiceContext?.consignee || '',
      invoicePhysicalQuantity: row.invoiceContext?.physicalQuantity ?? row.invoiceContext?.physicalQuantityCandidate ?? '',
      invoicePhysicalUnit: row.invoiceContext?.physicalUnit || '', linkedDnQuantity: row.invoiceContext?.linkedDnQuantity ?? '',
      mappedJob: fresh?.mappedJob || mapping.job, mappedSerial: fresh?.mappedJob ? fresh.mappedSerial : mapping.serial,
      mappedJobYear: fresh?.mappedJob && Number(fresh.mappedJob) !== Number(mapping.job) ? '' : mapping.year,
      suggestedJob: fresh?.suggestedJob || row.suggestedMatch?.jobCardNo || '', suggestedSerial: fresh?.suggestedSerial || '',
      erpIds: fresh ? fresh.matchedIds : [...new Set([row.erpTransactionId, row.existingDispatch?.id, ...(row.erpTransactions || []).map(tx => tx.id)].filter(Boolean))].join(', '),
      savedErpIds: [...new Set([row.erpTransactionId, row.existingDispatch?.id, ...(row.erpTransactions || []).map(tx => tx.id)].filter(Boolean))].join(', '),
      candidateIds: fresh?.candidateIds ?? (row.existingDocumentCandidates || []).map(tx => tx.id).filter(Boolean).join(', '),
      missingReferences: !effective.jobReference || !effective.serialReference,
    });
  }
  const result = [];
  for (const document of documents.values()) {
    const physical = document.lines.filter(line => line.role !== 'charge_only');
    if (!physical.length || physical.every(line => line.state === 'Entered')) continue;
    const pending = physical.filter(line => line.state !== 'Entered');
    document.status = pending.some(line => line.state === 'Verification pending') ? 'Verification pending'
      : physical.some(line => line.state === 'Entered') ? 'Partially entered'
        : pending.some(line => line.state === 'Check required') ? 'Check required' : 'Not entered';
    document.reason = [...new Set(pending.map(line => line.reason))].join(' | ');
    document.totalItems = physical.length;
    document.enteredItems = physical.length - pending.length;
    document.pendingItems = pending.length;
    document.reviewLineId = pending[0].id;
    document.missingReferences = pending.some(line => line.missingReferences);
    document.checkedAt = pending.every(line => line.checkedAt) ? pending.map(line => line.checkedAt).sort()[0] : '';
    result.push(document);
  }
  return result.sort((a, b) => b.date.localeCompare(a.date) || a.client.localeCompare(b.client)
    || a.number.localeCompare(b.number, 'en', { numeric: true }) || a.documentId.localeCompare(b.documentId));
}

// Excel interprets leading formula characters even inside quoted CSV cells.
export function missingReportCsv(documents, details = false) {
  const headers = ['Company', 'Client', 'Document type', 'Document number', 'Date', 'Financial year', 'Status', 'Reason',
    'Total items', 'Entered items', 'Pending items', 'Last checked', 'Source document ID'];
  if (details) headers.push('Source line ID', 'Line identity', 'Source fingerprint', 'Version', 'Source line index', 'Line role', 'Line status', 'Line reason',
    'Item', 'Item code', 'Description', 'Quantity', 'Unit', 'Physical quantity', 'Rate', 'Invoice amount', 'Delivery note amount',
    'Challan', 'Linked delivery notes', 'PO number', 'Lot reference', 'Source JC', 'Source S.No', 'Mapped JC', 'Mapped S.No', 'Mapped JC financial year',
    'Suggested JC (unconfirmed)', 'ERP transaction IDs', 'Possible ERP transaction IDs', 'Line last checked',
    'Invoice total (document value; repeated per item)', 'Buyer GSTIN', 'Consignee', 'Invoice physical quantity', 'Invoice physical unit', 'Linked DN quantity',
    'Suggested S.No (unconfirmed)', 'Previously saved ERP transaction IDs');
  const records = [headers];
  for (const document of documents) {
    const base = [document.company, document.client, document.type, document.number, document.date, document.financialYear,
      document.status, document.reason, document.totalItems, document.enteredItems, document.pendingItems, document.checkedAt, document.documentId];
    if (!details) { records.push(base); continue; }
    for (const line of document.lines) records.push([...base, line.id, line.lineIdentity, line.fingerprint, line.version, line.sourceLineIndex,
      line.role, line.state, line.reason, line.item, line.itemCode, line.description, line.quantity, line.unit, line.physicalQuantity, line.rate,
      document.type === 'Invoice' ? line.amount : '', document.type === 'Delivery note' ? line.amount : '',
      line.challan, line.linkedDnNos, line.poNumber, line.lotReference, line.sourceJob, line.sourceSerial,
      line.mappedJob, line.mappedSerial, line.mappedJobYear, line.suggestedJob, line.erpIds, line.candidateIds, line.checkedAt,
      line.invoiceTotal, line.buyerGstin, line.consignee, line.invoicePhysicalQuantity, line.invoicePhysicalUnit, line.linkedDnQuantity,
      line.suggestedSerial, line.savedErpIds]);
  }
  const cell = value => { const raw = text(value); const safe = /^[\s\uFEFF]*[=+@-]/u.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw; return `"${safe.replaceAll('"', '""')}"`; };
  return '\uFEFF' + records.map(record => record.map(cell).join(',')).join('\r\n') + '\r\n';
}
