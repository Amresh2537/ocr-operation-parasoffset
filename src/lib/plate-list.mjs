// Lists need row identities and completion receipts, not every register's
// transcription, corrections and ERP candidate inventory. Detail is read on open.
export const plateListProjection = Object.fromEntries([
  '_id', 'name', 'mimeType', 'status', 'erpStatus', 'version', 'createdAt',
  'updatedAt', 'erpUpdatedAt', 'rows.rowId', 'erpResults.rowId', 'erpResults.status',
].map(field => [field, 1]));

export async function readPlateRegister(record, call) {
  return record.summary ? (await call(`/api/plates/imports/${record.id}`)).import : record;
}
