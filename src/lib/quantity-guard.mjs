export function pendingQuantityBlock(quantity, pendingQty) {
  if (pendingQty == null || pendingQty === '' || !Number.isFinite(Number(pendingQty))) return null;
  if (Number(quantity) <= Number(pendingQty)) return null;
  return { reasonCode: 'over_quantity_confirmation_required', reason: `Qty ${quantity}, pending ${Number(pendingQty)}, excess ${Number(quantity) - Number(pendingQty)}`, pendingQty: Number(pendingQty), completedQty: Number(quantity), excessQty: Number(quantity) - Number(pendingQty) };
}
// Historical snapshots are UI cautions only. The server always reads fresh ERP state.
export function storedQuantityBlock(entry) {
  const snapshot = entry.erpPendingQuantity;
  return snapshot && Number(snapshot.operationId) === Number(entry.selectedOperationId) ? pendingQuantityBlock(entry.quantity, snapshot.pendingQty) : null;
}
