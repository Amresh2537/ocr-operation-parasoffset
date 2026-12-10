import { applyDispatchValuePolicy } from './dispatch-value-policy.mjs';

const fail = message => Object.assign(Error(message), { status: 409, code: 'DISPATCH_PAYLOAD_INVALID' });
const number = value => value == null || String(value).trim() === '' ? NaN : Number(value);
export const dispatchPostingContract = {
  version: 1,
  dispatchQty: 'Positive quantity physically dispatched on the source line. Never substitute order quantity or a monetary value.',
  effectiveQty: 'Equal to dispatchQty for a new physical dispatch. Zero only for verified invoice-only billing of an already counted delivery. Never blanket-replace historical zeros without checking the transaction type and delivery allocation.',
  orderQty: 'ERP master/order data. Read for matching and capacity, retain as internal evidence, omit from dispatch create requests.',
  jobValue: 'Invoice amount excluding GST, with verified charge allocation and exact allocation across splits. Use a true printed zero only for a genuine zero-value invoice. Omit all financial fields for an uninvoiced DN.',
  challanNo: 'Document/challan identity, separate from order quantity and monetary fields. Keep 2030 as 2030; never substitute numeric zero for missing identity.',
  challanStatus: 'ERP workflow status. Posting success does not prove Mapped or Received. Preserve the returned status; do not invent mapping/receipt evidence.',
  postingIdentity: 'Record actual initiating actor, mode, timestamp, source and attempt ID in the application audit. Request createdBy plus a trace in ERP remarks; ERP retention of those fields must be checked separately.',
  corrections: 'Fix an existing transaction by its immutable ERP ID with fresh before/after validation. Never create another physical dispatch to repair a value, effective quantity, status or signature.',
};

export function validateLinkedDnIds(payload) {
  if (!Object.hasOwn(payload, 'linkedDnIds')) return;
  if (typeof payload.invoiceNo !== 'string' || !payload.invoiceNo.trim()
    || !Array.isArray(payload.linkedDnIds) || !payload.linkedDnIds.length
    || payload.linkedDnIds.some(id => !Number.isSafeInteger(id) || id <= 0)
    || new Set(payload.linkedDnIds).size !== payload.linkedDnIds.length)
    throw fail('linkedDnIds requires an invoice number and unique positive integer DN transaction IDs.');
}

// The order quantity is ERP master data, not a field updated by a dispatch.
export function dispatchWirePayload(original) {
  validateLinkedDnIds(original);
  const payload = Object.fromEntries(Object.entries(applyDispatchValuePolicy(original)).filter(([key, value]) =>
    !key.startsWith('_') && !['orderQty', 'pendingQty', 'order_qty', 'pending_qty'].includes(key) && value != null));
  const quantity = number(payload.dispatchQty);
  if (!Number.isFinite(quantity) || quantity <= 0) throw fail('Dispatch quantity must be greater than zero; order quantity and job value cannot substitute for physical quantity.');
  if (!String(payload.challanNo || '').trim() || /^0+(?:\.0+)?$/.test(String(payload.challanNo).trim())) throw fail('A nonzero document/challan identity is required.');
  const invoiceOnly = payload.dispatchType === 'Only for Invoice';
  if (Object.hasOwn(payload, 'linkedDnIds') && !invoiceOnly)
    throw fail('DN transaction links on creation require an invoice-only entry.');
  if (!Object.hasOwn(original, 'effectiveQty')) payload.effectiveQty = invoiceOnly ? '0' : String(payload.dispatchQty);
  const effective = number(payload.effectiveQty);
  if (!Number.isFinite(effective) || (invoiceOnly ? effective !== 0 : effective !== quantity))
    throw fail(invoiceOnly ? 'An invoice-only entry must add zero effective quantity.' : 'A new physical dispatch must have effective quantity equal to dispatch quantity; explicit zero or missing quantities cannot be posted.');
  return payload;
}

export function dispatchPostingProvenance(line, actor, attemptId, at = new Date()) {
  const actorType = String(actor?.type || 'system');
  const mode = actorType === 'user' ? 'manual' : actorType === 'mcp' ? 'MCP' : actorType === 'automatic-ai-review' ? 'Claude fallback' : 'automatic';
  const actorId = actor?.userId ? String(actor.userId) : null;
  const actorName = actor?.displayName ? String(actor.displayName).slice(0, 150) : null;
  const createdBy = `OCR ${mode} | ${actorName || actorId || actorType}`.slice(0, 250);
  return { version: 1, mode, actorType, actorId, actorName, initiatedByType: actor?.initiatedByType || null, clientName: actor?.clientName || null, reviewId: actor?.reviewId || null,
    attemptId, at, lineId: String(line._id || line.id || ''), sourceDocument: line.voucherNumber || '', sourceGuid: line.voucherGuid || '', createdBy };
}

export function dispatchAuditActorLabel(entry) {
  if (entry.postingProvenance?.createdBy) return entry.postingProvenance.createdBy;
  const actor = entry.actor;
  if (!actor?.type) return 'Not recorded';
  const mode = actor.type === 'user' ? 'Manual' : actor.type === 'mcp' ? 'MCP' : actor.type === 'automatic-ai-review' ? 'Claude fallback'
    : /automatic|worker|received-push|bridge|maintenance/.test(actor.type) ? 'Automatic' : 'System';
  return `${mode}${actor.displayName || actor.userId ? ` | ${actor.displayName || actor.userId}` : ` | ${actor.type}`}`;
}

export function signedDispatchPayload(payload, provenance) {
  const trace = `[OCR attempt=${provenance.attemptId}; mode=${provenance.mode}; actor=${provenance.actorId || provenance.actorType}; at=${new Date(provenance.at).toISOString()}]`;
  return dispatchWirePayload({ ...payload, createdBy: provenance.createdBy, remarks: `${String(payload.remarks || '').slice(0, 1000)} ${trace}`.trim() });
}
