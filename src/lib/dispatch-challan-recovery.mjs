// Repair omitted source fields only when Tally returned the exact stored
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
    if (!fresh || (line.itemName && fresh.itemName !== line.itemName)
      || (line.quantity != null && Number(line.quantity) !== Number(fresh.quantity))) { lines.push(line); continue; }
    const recovered = {};
    for (const field of ['challanNo', 'jobReference', 'serialReference', 'linkedDnNos', 'poNumber']) {
      const value = fresh[field] || (field === 'challanNo' || field === 'linkedDnNos' ? incoming[field] : '');
      if ((!nonempty(line[field]) || (field === 'serialReference' && line[field] === '-')) && nonempty(value)) recovered[field] = value;
    }
    // Older bridges kept only the first BASICUSERDESCRIPTION element.
    if (nonempty(fresh.description) && (!nonempty(line.description) || fresh.description.startsWith(`${line.description}\n`))) recovered.description = fresh.description;
    const sourceRecovery = !line.source?.tallyXml && fresh.source?.tallyXml
      ? { ...line.source, ...fresh.source } : null;
    if (!Object.keys(recovered).length && !sourceRecovery) { lines.push(line); continue; }
    const guards = Object.keys(recovered).map(field => field === 'description' && nonempty(line[field])
      ? { [field]: { $in: [line[field], recovered[field]] } }
      : { $or: [{ [field]: { $exists: false } }, { [field]: { $in: ['', null, recovered[field], ...(field === 'serialReference' ? ['-'] : [])] } }] });
    if (sourceRecovery) guards.push({ $or: [{ 'source.tallyXml': { $exists: false } }, { 'source.tallyXml': '' }] });
    // The document write lease is held by the caller. Row guards also exclude
    // any save/review that has progressed since this snapshot.
    await db.collection('dispatch_lines').updateMany({
      companyKey: key, voucherGuid: incoming.voucherGuid, lineIdentity: line.lineIdentity,
      sourceAlterId: incoming.alterId, sourcePresent: true,
      $and: guards, attemptId: { $exists: false },
      processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    }, {
      $set: { ...recovered,
        ...(sourceRecovery ? { source: sourceRecovery, 'sourceOriginal.source': sourceRecovery } : {}),
        ...Object.fromEntries(Object.entries(recovered).map(([field, value]) => [`sourceOriginal.${field}`, value])),
        ...(!sourceRecovery && recovered.description ? { 'source.description': recovered.description } : {}),
        ...(recovered.challanNo ? { 'sourceOriginal.voucherChallanNo': incoming.challanNo || '' } : {}),
        processingState: 'UNPROCESSED', reportOnly: true, syncMode: 'RECONCILIATION',
        sourceMetadataRecoveredAt: now, updatedAt: now },
      $inc: { version: 1 },
      $unset: { proposedPayloads: '', ruleResult: '' },
      $push: { events: { at: now, state: 'UNPROCESSED', message: 'Missing dispatch source fields recovered from the same Tally voucher version; report-only recheck required.' } },
    });
    lines.push({ ...line, ...recovered, ...(sourceRecovery ? { source: sourceRecovery } : {}) });
    changed = true;
  }
  const recoverHeader = !nonempty(existing.challanNo) && nonempty(incoming.challanNo);
  const recoverDn = !nonempty(existing.linkedDnNos) && nonempty(incoming.linkedDnNos);
  const recoverSource = !existing.source?.tallyXml && incoming.source?.tallyXml;
  if (changed || recoverHeader || recoverDn || recoverSource) await db.collection('dispatch_documents').updateOne({
    companyKey: key, voucherGuid: incoming.voucherGuid, alterId: incoming.alterId,
  }, { $set: { ...(changed ? { lines } : {}), ...(recoverHeader ? { challanNo: incoming.challanNo } : {}),
    ...(recoverDn ? { linkedDnNos: incoming.linkedDnNos } : {}),
    ...(recoverSource ? { source: { ...existing.source, ...incoming.source } } : {}),
    sourceMetadataRecoveredAt: now, updatedAt: now } });
}
