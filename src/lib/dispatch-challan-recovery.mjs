// Repair an omitted source field only when Tally returned the exact stored
// voucher version. This never reopens posted/uncertain rows or sends ERP writes.
export async function recoverMissingDispatchChallans(db, existing, incoming, key, now) {
  if (Number(existing.alterId) !== incoming.alterId || incoming.isCancelled || incoming.isOptional) return;
  const nonempty = value => Boolean(String(value || '').trim());
  if (nonempty(existing.challanNo) && nonempty(incoming.challanNo)
    && String(existing.challanNo).trim() !== String(incoming.challanNo).trim()) return;
  const incomingLines = new Map(incoming.lines.map(line => [line.lineIdentity, line]));
  let changed = false;
  const lines = [];
  for (const line of existing.lines || []) {
    const fresh = incomingLines.get(line.lineIdentity);
    const challanNo = fresh && (fresh.challanNo || incoming.challanNo);
    if (nonempty(line.challanNo) || !nonempty(challanNo)) { lines.push(line); continue; }
    // The document write lease is held by the caller. Row guards also exclude
    // any save/review that has progressed since this snapshot.
    await db.collection('dispatch_lines').updateMany({
      companyKey: key, voucherGuid: incoming.voucherGuid, lineIdentity: line.lineIdentity,
      sourceAlterId: incoming.alterId, sourcePresent: true,
      challanNo: { $in: ['', null] }, attemptId: { $exists: false },
      processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    }, {
      $set: { challanNo, 'sourceOriginal.challanNo': challanNo,
        'sourceOriginal.voucherChallanNo': incoming.challanNo || '',
        processingState: 'UNPROCESSED', reportOnly: true, syncMode: 'RECONCILIATION',
        sourceMetadataRecoveredAt: now, updatedAt: now },
      $inc: { version: 1 },
      $unset: { proposedPayloads: '', ruleResult: '' },
      $push: { events: { at: now, state: 'UNPROCESSED', message: 'Missing challan recovered from the same Tally voucher version; report-only recheck required.' } },
    });
    lines.push({ ...line, challanNo });
    changed = true;
  }
  const recoverHeader = !nonempty(existing.challanNo) && nonempty(incoming.challanNo);
  if (changed || recoverHeader) await db.collection('dispatch_documents').updateOne({
    companyKey: key, voucherGuid: incoming.voucherGuid, alterId: incoming.alterId,
  }, { $set: { ...(changed ? { lines } : {}), ...(recoverHeader ? { challanNo: incoming.challanNo } : {}),
    sourceMetadataRecoveredAt: now, updatedAt: now } });
}
