import "server-only";
import { isInvoiceCharge, planInvoiceBilling } from './dispatch-invoice-billing.mjs';

// A single-row review prepares its voucher's charge context, but does not
// evaluate, approve or post the other physical items in that voucher.
export async function prepareReviewedInvoiceBilling(db, id, actor, expectedVersion) {
  const selected = await db.collection('dispatch_lines').findOne({ _id: id });
  if (!selected) throw Object.assign(new Error('Dispatch line not found.'), { status: 404 });
  if (expectedVersion !== undefined && Number(selected.version || 0) !== Number(expectedVersion))
    throw Object.assign(new Error('This dispatch row changed. Refresh before reviewing.'), { status: 409 });
  if (!['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'].includes(selected.processingState)
    || selected.attemptId || selected.erpTransactionId || selected.sourcePresent === false) return selected;
  const rows = await db.collection('dispatch_lines').find({ companyKey: selected.companyKey,
    voucherGuid: selected.voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  const current = rows.find(row => String(row._id) === String(id));
  if (!current || Number(current.version || 0) !== Number(selected.version || 0))
    throw Object.assign(new Error('This dispatch row changed. Refresh before reviewing.'), { status: 409 });
  const prepared = await prepareAutomaticInvoiceBilling(db, rows, actor);
  const result = prepared.find(row => String(row._id) === String(id)) || selected;
  if (!/delivery|^dn$|return/i.test(result.voucherTypeName || '') && !isInvoiceCharge(result)
    && rows.some(isInvoiceCharge) && !result.invoiceBilling)
    throw Object.assign(new Error('Invoice charges could not be allocated. Review missing source details or previous voucher writes before submitting this item.'), { status: 409 });
  return result;
}

export async function prepareAutomaticInvoiceBilling(db, rows, actor) {
  const plan = planInvoiceBilling(rows);
  if (!plan) return rows;
  const changes = [];
  const now = new Date();
  for (const { row, billing } of plan.items) {
    if (row.quantityRole === 'physical_item' && Object.entries(billing).every(([key, value]) =>
      JSON.stringify(row.invoiceBilling?.[key]) === JSON.stringify(value))) continue;
    changes.push({ row, set: { quantityRole: 'physical_item', invoiceBilling: { ...billing, preparedAt: now, actor },
      processingState: 'UNPROCESSED', proposedPayloads: [], automaticMatch: null } });
  }
  for (const row of plan.charges) {
    const targets = plan.items.filter(item => item.billing.includedChargeIds.includes(String(row._id)));
    const primaryId = targets.length === 1 ? targets[0].row._id : null;
    const targetIds = targets.map(item => String(item.row._id));
    if (row.quantityRole === 'charge_only' && String(row.billingIncludedInLineId) === String(primaryId)
      && JSON.stringify(row.billingAllocatedToLineIds || targetIds) === JSON.stringify(targetIds)) continue;
    changes.push({ row, set: { quantityRole: 'charge_only', billingIncludedInLineId: primaryId,
      billingAllocatedToLineIds: targetIds, invoiceBilling: null, proposedPayloads: [], automaticMatch: null } });
  }
  if (!changes.length) return rows;
  const session = db.client.startSession();
  try {
    await session.withTransaction(async () => {
      const document = await db.collection('dispatch_documents').findOne({ companyKey: rows[0].companyKey, voucherGuid: rows[0].voucherGuid }, { session });
      if (!document || new Date(document.writeLock?.expiresAt || 0) > now) throw Object.assign(new Error('Invoice is being written or its source is unavailable.'), { status: 409 });
      for (const { row, set } of changes) {
        const result = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version ?? { $exists: false }, processingState: row.processingState,
          attemptId: { $in: [null] }, erpTransactionId: { $in: [null] } }, { $set: { ...set, updatedAt: now }, $inc: { version: 1 },
          $push: { events: { at: now, actor, state: row.processingState, message: 'Application prepared item invoice value excluding GST. Service/packing quantities are charge context; linked deliveries require verification before billing.' } } }, { session });
        if (result.matchedCount !== 1) throw Object.assign(new Error('Invoice changed during billing preparation.'), { status: 409 });
      }
      const changedById = new Map(changes.map(change => [String(change.row._id), change]));
      await db.collection('dispatch_documents').updateOne({ _id: document._id }, { $set: { updatedAt: now,
        lines: document.lines.map((line, index) => {
          const row = rows.find(row => row.sourceLineIndex === index);
          const change = row && changedById.get(String(row._id));
          return change ? { ...line, quantityRole: change.set.quantityRole, ...(change.set.invoiceBilling ? { invoiceBilling: change.set.invoiceBilling } : {}) } : line;
        }),
      } }, { session });
    });
  } finally { await session.endSession(); }
  // Return only the versions this preparation wrote. A subsequent edit must
  // fail the caller's version check rather than be adopted as reviewed input.
  const changedById = new Map(changes.map(change => [String(change.row._id), change.set]));
  return rows.map(row => {
    const set = changedById.get(String(row._id));
    return set ? { ...row, ...set, updatedAt: now, version: Number(row.version || 0) + 1 } : row;
  });
}
