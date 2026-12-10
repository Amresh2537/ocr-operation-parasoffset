import "server-only";
import { ObjectId } from 'mongodb';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { expandDispatchSources } from './dispatch-source-compression.mjs';
import { linkedFamilyReferences, linkedFamilyMemberSnapshot, planLinkedInvoiceFamily } from './dispatch-linked-family.mjs';
import { findFmsEntries } from './dispatch-erp-client';

export async function inferLinkedInvoiceReferences(db, line, actor) {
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

export async function assertLinkedInvoiceReferencesCurrent(db, line) {
  const proof = line.linkedInvoiceMatch;
  if (!proof) return;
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
