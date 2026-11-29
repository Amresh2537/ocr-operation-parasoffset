export function dispatchActionResult(body, row) {
  const state = body.state;
  const issues = [...new Set((body.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity))
    .map(flag => flag.reason || flag.code).filter(Boolean))];
  const outcomes = {
    POSTED: ['success', 'Verified in ERP', 'Dispatch verified in ERP. Moving to the next held entry.'],
    ALREADY_RECORDED: ['success', 'Already recorded in ERP', 'Existing dispatch verified in ERP. No duplicate was written.'],
    REJECTED: ['info', 'Source line rejected', 'Source line rejected with your reason.'],
    READY_TO_POST: ['info', 'Ready for ERP posting', 'The entry passed its checks. ERP posting still depends on the source mode and server write settings.'],
    VERIFICATION_REQUIRED: ['warning', 'ERP verification required', 'The previous write outcome must be verified before another write.'],
    POSTING: ['info', 'ERP verification in progress', 'The ERP request is still being verified. Do not submit it again.'],
  };
  const [tone, title, message] = outcomes[state] || ['warning', 'Review still required', 'This entry is still held. Resolve the remaining issues below, then save again.'];
  return { tone, title, message, issues, voucherNumber: row.voucherNumber, itemName: row.description?.split(/\r?\n/)[0] || row.itemName };
}
