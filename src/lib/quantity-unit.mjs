function unitKey(value) {
  const key = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['sheet', 'sheets'].includes(key)) return 'sheet';
  if (['piece', 'pieces', 'pc', 'pcs'].includes(key)) return 'piece';
  if (['book', 'books'].includes(key)) return 'book';
  return key;
}

// PDF units describe the register; ERP units describe the selected operation.
// A reviewer must reconcile the entered ERP quantity. Never infer a conversion
// from section/thread counts or silently replace the source unit.
export function quantityUnitWarning(source, operation) {
  const pdfUnit = String(source?.unit ?? '').trim();
  const erpUnit = String(operation?.unit ?? '').trim();
  if (!pdfUnit || !erpUnit || unitKey(pdfUnit) === unitKey(erpUnit)) return null;
  const operationId = operation.operationId ?? source.selectedOperationId;
  return `PDF unit “${pdfUnit}” differs from ERP unit “${erpUnit}”. Verify completed quantity ${source.quantity} ${erpUnit} for ${operation.operationName || 'ERP operation'}${operationId ? ` (#${operationId})` : ''} before saving. No unit conversion is applied.`;
}
