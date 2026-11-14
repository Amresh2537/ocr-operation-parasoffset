const delivery = value => /delivery|^dn$/i.test(value || '');
const identity = row => JSON.stringify([row.companyKey, row.voucherGuid]);
export const compareReceivedVouchers = (a, b) => Number(!delivery(a.voucherTypeName)) - Number(!delivery(b.voucherTypeName))
  || Number(b.priority || 0) - Number(a.priority || 0)
  || a.voucherDate.localeCompare(b.voucherDate) || a.voucherNumber.localeCompare(b.voucherNumber, 'en', { numeric: true }) || a.companyKey.localeCompare(b.companyKey);

export function prioritizeReceivedVouchers(run, voucherGuids) {
  if (!['RUNNING', 'BUSY'].includes(run.status)) return null;
  const anchor = run.cursor + (run.status === 'BUSY' ? 1 : 0);
  const remaining = run.queue.slice(anchor);
  if (!remaining.some(row => voucherGuids.has(row.voucherGuid))) return null;
  return [...run.queue.slice(0, anchor), ...remaining.map(row => voucherGuids.has(row.voucherGuid) ? { ...row, priority: 1 } : row).sort(compareReceivedVouchers)];
}

export function admitReceivedVouchers(run, incoming) {
  if (!['RUNNING', 'BUSY'].includes(run.status)) return null;
  // A claimed last voucher still has an older completion decision in flight.
  // Defer admission until that claim settles rather than changing its outcome.
  if (run.status === 'BUSY' && run.cursor + 1 >= run.queue.length) return null;
  const known = new Set(run.queue.map(identity));
  const added = incoming.filter(row => !known.has(identity(row))).slice(0, Math.max(0, 50000 - run.queue.length));
  if (!added.length) return null;
  const anchor = run.cursor + (run.status === 'BUSY' ? 1 : 0);
  return { added: added.length, queue: [...run.queue.slice(0, anchor), ...[...run.queue.slice(anchor), ...added].sort(compareReceivedVouchers)] };
}

export function queueAdmissionUpdate(run, queue, now = new Date()) {
  return {
    filter: { _id: run._id, runId: run.runId, status: run.status, cursor: run.cursor, updatedAt: run.updatedAt,
      queueRevision: run.queueRevision ?? { $exists: false } },
    update: { $set: { queue, queueRevision: (run.queueRevision || 0) + 1, queueUpdatedAt: now,
      // Receiving data must not extend an active ERP write's stale-claim lease.
      ...(run.status === 'RUNNING' ? { updatedAt: now } : {}) } },
  };
}
