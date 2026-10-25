// Keep individual vouchers intact while bounding each hosted ingestion request.
export function voucherBatches(documents) {
  const batches = [];
  let batch = [];
  let lines = 0;
  for (const document of documents) {
    const count = document.lines?.length || 0;
    if (batch.length && (batch.length >= 20 || lines + count > 100)) {
      batches.push(batch);
      batch = [];
      lines = 0;
    }
    batch.push(document);
    lines += count;
  }
  if (batch.length || !batches.length) batches.push(batch);
  return batches;
}
