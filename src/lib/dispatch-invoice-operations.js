import "server-only";
import { ObjectId } from 'mongodb';
import { createHash, randomUUID } from 'node:crypto';
import { expandDispatchSources } from './dispatch-source-compression.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { isInvoiceCharge, invoiceBillingSourceKey, planSourceInvoiceBilling } from './dispatch-invoice-billing.mjs';
import { invoiceBillingLineRoles } from './dispatch-charge-kind.mjs';

const open = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR']);
const fail = message => Object.assign(new Error(message), { status: 409 });
const sourceRows = rows => invoiceBillingLineRoles(rows.map(row => {
  const source = effectiveDispatchSource(expandDispatchSources(row));
  return { ...source, quantityRole: source.invoiceQuantityRole?.role || source.quantityRole, invoiceBilling: undefined };
}));
const signature = rows => createHash('sha256').update(JSON.stringify(rows.map(row => [String(row._id), row.version,
  row.processingState, row.quantityRole, row.attemptId, row.erpTransactionId, invoiceBillingSourceKey(row), row.billingAllocations,
  row.billingAllocationEvidence, row.invoiceQuantityRole, String(row.billingIncludedInLineId || '')]).sort())).digest('hex');
const editable = rows => rows.every(row => open.has(row.processingState) && !row.attemptId && !row.erpTransactionId && row.sourcePresent !== false);

async function context(db, id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw fail('Invalid dispatch line.');
  const selected = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(String(id)), sourcePresent: true });
  if (!selected) throw fail('Dispatch line not found.');
  if (/delivery|^dn$|return/i.test(selected.voucherTypeName || '')) throw fail('Operations billing is available on invoices. Delivery quantities remain on their delivery notes.');
  const rows = await db.collection('dispatch_lines').find({ companyKey: selected.companyKey,
    voucherGuid: selected.voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).limit(201).toArray();
  if (!rows.length || rows.length > 200) throw fail('Invoice has too many lines for a single billing allocation.');
  const document = await db.collection('dispatch_documents').findOne({ companyKey: selected.companyKey, voucherGuid: selected.voucherGuid });
  if (!document || document.documentState !== 'RECEIVED' || document.isCancelled) throw fail('The original invoice is unavailable or cancelled.');
  return { rows, document, selected };
}

function summary(rows) {
  const sources = sourceRows(rows), items = sources.filter(row => !isInvoiceCharge(row)), charges = sources.filter(isInvoiceCharge);
  let plan, issue = '';
  try { plan = planSourceInvoiceBilling(sources, { includeDirectItems: sources.some(row => row.invoiceQuantityRole) }); } catch (error) { issue = error.message; }
  const view = row => ({ id: String(row._id), itemName: row.itemName,
    title: String(row.description || '').split(/\r?\n/)[0] || row.itemName,
    job: row.jobReference || '', serial: row.serialReference || '', quantity: row.quantity, unit: row.unit || '',
    amount: row.amount, linkedDnNos: row.linkedDnNos || '', canCountQuantity: !isInvoiceCharge({ itemName: row.itemName,
      invoiceStandaloneGoods: row.invoiceStandaloneGoods, quantityRole: 'physical_item' }) });
  return { items: items.map(row => ({ ...view(row), billing: plan?.items.find(item => String(item.row._id) === String(row._id))?.billing })),
    charges: charges.map(row => {
      const planned = plan?.items.flatMap(item => (item.billing.chargeBreakdown || []).filter(share => share.id === String(row._id))
        .map(share => ({ lineId: String(item.row._id), amount: share.amount })));
      return { ...view(row), shares: planned || row.billingAllocations || [] };
    }), issue };
}

export async function getInvoiceOperations(db, id) {
  const { rows, document } = await context(db, id);
  return { ...summary(rows), token: signature(rows), editable: editable(rows) && !(new Date(document.writeLock?.expiresAt || 0) > new Date()),
    voucherNumber: rows[0].voucherNumber, partyName: rows[0].partyName };
}

// Local, audited preparation only. This endpoint never calls an ERP writer.
export async function saveInvoiceOperations(db, id, input, actor) {
  if (!actor?.userId) throw Object.assign(new Error('Sign in to allocate invoice charges.'), { status: 401 });
  const initial = await context(db, id);
  const leaseId = randomUUID(), filter = { _id: initial.document._id, documentState: 'RECEIVED', isCancelled: { $ne: true } };
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ ...filter,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
  { $set: { writeLock: { attemptId: leaseId, expiresAt: new Date(Date.now() + 300000) } } }, { returnDocument: 'after' });
  if (!locked) throw fail('This invoice is being synced or posted. Reload its billing before saving.');
  try {
    const { rows } = await context(db, id);
    if (input.token !== signature(rows)) throw fail('Invoice source or allocation changed. Reload the current operations before saving.');
    if (!editable(rows)) throw fail('An invoice item is already posted or awaiting verification. Reconcile its existing ERP entry before changing billing.');
    let sources = sourceRows(rows);
    if (input.roles?.length) {
      if (input.roles.length !== rows.length || new Set(input.roles.map(row => row.lineId)).size !== rows.length)
        throw fail('Choose a quantity role for every invoice line exactly once.');
      sources = sources.map(row => {
        const choice = input.roles.find(choice => choice.lineId === String(row._id));
        if (!choice || !['physical_item', 'charge_only'].includes(choice.role)) throw fail('An invoice line has an invalid quantity role.');
        if (choice.role === 'physical_item' && isInvoiceCharge({ itemName: row.itemName,
          invoiceStandaloneGoods: row.invoiceStandaloneGoods, quantityRole: 'physical_item' }))
          throw fail('A named service charge cannot add physical dispatch quantity.');
        return { ...row, quantityRole: choice.role,
          invoiceQuantityRole: { role: choice.role, sourceKey: invoiceBillingSourceKey(row), actor, at: new Date() } };
      });
    }
    const charges = sources.filter(isInvoiceCharge), items = sources.filter(row => !isInvoiceCharge(row));
    if (!items.length) throw fail('Keep at least one main item to count the goods quantity.');
    if (!charges.length && !input.roles?.length) throw fail('Review every line quantity role before restoring a goods-only invoice.');
    if (!Array.isArray(input.allocations) || input.allocations.length !== charges.length
      || new Set(input.allocations.map(row => row.chargeId)).size !== charges.length)
      throw fail('Allocate every service charge exactly once.');
    const candidate = sources.map(row => {
      if (!isInvoiceCharge(row)) return row;
      const allocation = input.allocations.find(allocation => allocation.chargeId === String(row._id));
      if (!allocation) throw fail('An invoice service charge is missing its allocation.');
      return { ...row, billingIncludedInLineId: null, billingAllocations: allocation.shares,
        billingAllocationEvidence: { sourceKey: invoiceBillingSourceKey(row),
          targetKeys: Object.fromEntries(items.map(item => [String(item._id), invoiceBillingSourceKey(item)])), actor, at: new Date() } };
    });
    const plan = planSourceInvoiceBilling(candidate, { includeDirectItems: Boolean(input.roles?.length) });
    if (!plan) throw fail('The invoice source needs review before allocating billing.');
    const changes = rows.map(row => {
      const prepared = plan.items.find(item => String(item.row._id) === String(row._id));
      if (prepared) return { row, set: { quantityRole: 'physical_item', invoiceBilling: { ...prepared.billing, actor, preparedAt: new Date() },
        invoiceQuantityRole: candidate.find(item => String(item._id) === String(row._id)).invoiceQuantityRole || null,
        ...(row.quantityRole === 'charge_only' ? { billingAllocations: null, billingAllocationEvidence: null,
          billingIncludedInLineId: null, billingAllocatedToLineIds: [] } : {}),
        processingState: 'UNPROCESSED', proposedPayloads: [], automaticMatch: null } };
      const charge = candidate.find(item => String(item._id) === String(row._id));
      const targetIds = charge.billingAllocations.map(share => share.lineId);
      return { row, set: { quantityRole: 'charge_only', billingAllocations: charge.billingAllocations,
        invoiceQuantityRole: charge.invoiceQuantityRole || null,
        invoiceBilling: null,
        billingAllocationEvidence: charge.billingAllocationEvidence, billingAllocatedToLineIds: targetIds,
        billingIncludedInLineId: targetIds.length === 1 ? new ObjectId(targetIds[0]) : null,
        proposedPayloads: [], automaticMatch: null } };
    });
    const session = db.client.startSession();
    try {
      await session.withTransaction(async () => {
        // Touch the document in the transaction so an expired/stolen lease
        // conflicts with every line update, including another posting attempt.
        const owner = await db.collection('dispatch_documents').updateOne({ ...filter, 'writeLock.attemptId': leaseId },
          { $set: { updatedAt: new Date() } }, { session });
        if (owner.matchedCount !== 1) throw fail('Invoice lease changed. Reload before saving.');
        for (const { row, set } of changes) {
          const saved = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version ?? { $exists: false },
            processingState: row.processingState, sourcePresent: true, attemptId: { $in: [null] }, erpTransactionId: { $in: [null] } },
          { $set: { ...set, updatedAt: new Date() }, $inc: { version: 1 }, $push: { billingAllocationHistory: {
            at: new Date(), actor, note: input.note || 'Reviewed quantity-once invoice billing.',
            before: { invoiceBilling: row.invoiceBilling, allocations: row.billingAllocations,
              includedInLineId: row.billingIncludedInLineId, quantityRole: row.quantityRole, quantityChoice: row.invoiceQuantityRole },
            after: { invoiceBilling: set.invoiceBilling, allocations: set.billingAllocations, quantityChoice: set.invoiceQuantityRole }, sourceFingerprint: row.sourceFingerprint,
          } } }, { session });
          if (saved.matchedCount !== 1) throw fail('An invoice item changed. Reload and review the complete allocation.');
        }
        const byId = new Map(changes.map(change => [String(change.row._id), change.set]));
        await db.collection('dispatch_documents').updateOne({ ...filter, 'writeLock.attemptId': leaseId }, { $set: {
          invoiceOperations: { actor, at: new Date(), note: input.note || '', token: input.token },
          lines: (locked.lines || []).map((line, index) => {
            const row = rows.find(row => row.sourceLineIndex === index), set = row && byId.get(String(row._id));
            return set ? { ...line, quantityRole: set.quantityRole, invoiceBilling: set.invoiceBilling || null } : line;
          }),
        } }, { session });
      });
    } finally { await session.endSession(); }
    const primary = plan.items.find(item => String(item.row._id) === String(id)) || plan.items[0];
    return { saved: true, erpWrites: 0, primaryLineId: String(primary.row._id) };
  } finally {
    await db.collection('dispatch_documents').updateOne({ _id: initial.document._id, 'writeLock.attemptId': leaseId }, { $unset: { writeLock: '' } });
  }
}
