import "server-only";
import { ObjectId } from 'mongodb';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { expandDispatchSources } from './dispatch-source-compression.mjs';
import { linkedFamilyReferences, linkedFamilyMemberSnapshot, planLinkedInvoiceFamily, sameChallanInvoiceDelivery } from './dispatch-linked-family.mjs';
import { normalizeStoredDispatchLine } from './dispatch-source-refresh.mjs';
import { findFmsEntries } from './dispatch-erp-client';

export async function inferLinkedInvoiceReferences(db, line, actor) {
  line = await inferChallanInvoiceReferences(db, line, actor);
  const raw = dispatchSourceReferences({ ...line, linkedInvoiceMatch: undefined });
  if (!line.sourceFingerprint || line.quantityRole !== 'physical_item' || (raw.jobReference && raw.serialReference)
    || line.attemptId || line.erpTransactionId || line.linkedInvoiceMatch?.sourceFingerprint === line.sourceFingerprint) return line;
  let invoice = line;
  if (/delivery|^dn$/i.test(line.voucherTypeName || '')) {
    const candidates = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, sourcePresent: true,
      partyName: line.partyName, voucherDate: { $gte: line.voucherDate }, linkedDnNos: { $exists: true, $ne: '' } }).limit(101).toArray();
    const matches = candidates.filter(row => !/delivery|^dn$/i.test(row.voucherTypeName || '') && linkedFamilyReferences(row).includes(line.voucherNumber));
    if (candidates.length > 100 || matches.length !== 1) return line;
    invoice = matches[0];
  }
  const refs = linkedFamilyReferences(invoice);
  if (!refs.length || refs.length > 20) return line;
  const [invoiceRows, notes] = await Promise.all([
    db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: invoice.voucherGuid, sourcePresent: true }).toArray(),
    db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherNumber: { $in: refs }, sourcePresent: true }).toArray(),
  ]);
  const currentInvoice = dispatchSourceReferences(expandDispatchSources(invoice));
  const job = currentInvoice.jobReference;
  const itemName = String(currentInvoice.description || '').split(/\r?\n/)[0] || currentInvoice.itemName;
  if (!job && (!itemName || itemName.length < 12)) return line;
  const entries = await findFmsEntries({ ...(job ? { jobNo: job } : { itemName, partyName: currentInvoice.partyName }), voucherDate: invoice.voucherDate });
  const plan = planLinkedInvoiceFamily(invoiceRows.map(expandDispatchSources), notes.map(expandDispatchSources), entries);
  if (!plan) return line;
  const member = plan.members.find(member => member.id === String(line._id));
  if (!member) return line;
  const match = { ...plan, sourceFingerprint: member.sourceFingerprint, at: new Date(), actor };
  // Metadata only: retain original source fields and reviewer overrides.
  const result = await db.collection('dispatch_lines').findOneAndUpdate({ _id: line._id, version: line.version,
    sourceFingerprint: line.sourceFingerprint, processingState: line.processingState },
    { $set: { linkedInvoiceMatch: match, updatedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
  if (!result) throw Object.assign(Error('Linked invoice source changed while resolving its JOB/S.No. Recheck before posting.'), { status: 409 });
  return expandDispatchSources(result);
}

async function inferChallanInvoiceReferences(db, line, actor) {
  const source = row => dispatchSourceReferences(normalizeStoredDispatchLine({ ...row, linkedInvoiceMatch: undefined }));
  const current = source(line);
  if (!line.sourceFingerprint || !current.challanNo || !current.jobReference || !current.serialReference
    || line.attemptId || line.erpTransactionId || line.linkedInvoiceMatch || current.linkedDnNos) return line;
  const rows = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, sourcePresent: true,
    $or: [{ challanNo: current.challanNo }, { dispatchDocumentNumber: current.challanNo },
      { 'invoiceContext.dispatchDocumentNumber': current.challanNo }, { 'overrides.values.challanNo': current.challanNo }] }).limit(101).toArray();
  if (rows.length > 100) return line;
  const invoices = rows.filter(row => !/delivery|^dn$/i.test(row.voucherTypeName || ''));
  const notes = rows.filter(row => /delivery|^dn$/i.test(row.voucherTypeName || ''));
  const pairs = invoices.flatMap(invoice => notes.filter(note => sameChallanInvoiceDelivery(source(invoice), source(note)))
    .map(note => ({ invoice, note })));
  const pair = pairs.find(pair => [pair.invoice, pair.note].some(row => String(row._id) === String(line._id)));
  if (!pair || pairs.filter(value => String(value.invoice._id) === String(pair.invoice._id)).length !== 1
    || pairs.filter(value => String(value.note._id) === String(pair.note._id)).length !== 1
    || [pair.invoice, pair.note].some(row => !row.sourceFingerprint || row.attemptId || row.erpTransactionId
      || !['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'].includes(row.processingState))) return line;
  const refs = linkedFamilyReferences(source(pair.invoice));
  if (refs.length && (refs.length !== 1 || refs[0] !== pair.note.voucherNumber)) return line;
  const members = [pair.invoice, pair.note].map(row => ({ id: String(row._id), voucherGuid: row.voucherGuid,
    sourceFingerprint: row.sourceFingerprint, sourceSnapshot: linkedFamilyMemberSnapshot(expandDispatchSources(row)) }));
  for (const row of [pair.invoice, pair.note]) {
    const match = { sourceFingerprint: row.sourceFingerprint, inferredDnNo: pair.note.voucherNumber,
      jobCardNo: current.jobReference, serialReference: current.serialReference, members, at: new Date(), actor };
    const updated = await db.collection('dispatch_lines').findOneAndUpdate({ _id: row._id, version: row.version,
      sourceFingerprint: row.sourceFingerprint, processingState: row.processingState,
      $or: [{ attemptId: { $exists: false } }, { attemptId: null }] },
    { $set: { linkedInvoiceMatch: match }, $inc: { version: 1 } }, { returnDocument: 'after' });
    if (!updated) throw Object.assign(Error('Invoice/DN changed during automatic linking. Recheck.'), { status: 409 });
    if (String(row._id) === String(line._id)) line = expandDispatchSources(updated);
  }
  return line;
}

export async function assertLinkedInvoiceReferencesCurrent(db, line) {
  const proof = line.linkedInvoiceMatch;
  if (!proof) return;
  if (proof.inferredDnNo && !/delivery|^dn$/i.test(line.voucherTypeName || '')
    && dispatchSourceReferences(line).linkedDnNos !== proof.inferredDnNo)
    throw Object.assign(Error('The inferred invoice/DN link changed. Reconcile the family before posting.'), { status: 409 });
  const ids = proof.members.map(member => new ObjectId(member.id));
  const [rows, documents] = await Promise.all([
    db.collection('dispatch_lines').find({ _id: { $in: ids }, companyKey: line.companyKey, sourcePresent: true }).toArray(),
    db.collection('dispatch_documents').find({ companyKey: line.companyKey, voucherGuid: { $in: proof.members.map(member => member.voucherGuid) } }).toArray(),
  ]);
  if (rows.length !== proof.members.length || documents.length !== new Set(proof.members.map(member => member.voucherGuid)).size
    || documents.some(doc => !['RECEIVED','SOURCE_OPTIONAL'].includes(doc.documentState) || doc.isCancelled)
    || proof.members.some(member => !rows.some(row => String(row._id) === member.id && row.sourceFingerprint === member.sourceFingerprint
      && linkedFamilyMemberSnapshot(expandDispatchSources(row)) === member.sourceSnapshot
      && !['SOURCE_CANCELLED','SOURCE_REMOVED','SOURCE_CHANGED_AFTER_POST','FORCE_CLOSED', 'REJECTED'].includes(row.processingState))))
    throw Object.assign(Error('Linked invoice/DN evidence changed. Reconcile the family before posting inferred references.'), { status: 409 });
}
