import "server-only";
import { planInvoiceBilling } from './dispatch-invoice-billing.mjs';

export async function prepareAutomaticInvoiceBilling(db, rows, actor) {
  const plan = planInvoiceBilling(rows);
  if (!plan) return rows;
  const changes = [];
  const now = new Date();
  for (const { row, billing } of plan.items) {
    if (row.invoiceBilling?.calculationVersion === billing.calculationVersion && row.invoiceBilling?.jobValue === billing.jobValue
      && JSON.stringify(row.invoiceBilling.includedChargeIds) === JSON.stringify(billing.includedChargeIds)) continue;
    changes.push({ row, set: { quantityRole: 'physical_item', invoiceBilling: { ...billing, preparedAt: now, actor } } });
  }
  for (const row of plan.charges) {
    const primaryId = plan.items[0].row._id;
    if (row.quantityRole === 'charge_only' && String(row.billingIncludedInLineId) === String(primaryId)) continue;
    changes.push({ row, set: { quantityRole: 'charge_only', billingIncludedInLineId: primaryId, proposedPayloads: [], automaticMatch: null } });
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
          $push: { events: { at: now, actor, state: row.processingState, message: 'Application prepared invoice value excluding GST. Packing is charge context; verified linked deliveries must prevent double dispatch.' } } }, { session });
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
  return db.collection('dispatch_lines').find({ companyKey: rows[0].companyKey, voucherGuid: rows[0].voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
}
