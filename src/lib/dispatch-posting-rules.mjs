import { createHash, randomUUID } from 'node:crypto';
import { requestDispatchPolicyRecheck } from './dispatch-policy-recheck.mjs';
import { dispatchPartyKey, staticDispatchPartyKey } from './dispatch-party-name.mjs';

const fail = message => Object.assign(new Error(message), { status: 409, code: 'POSTING_RULE_BLOCKED' });
const partyKey = dispatchPartyKey;
export const postingPartyMatches = (left, right) => Boolean(partyKey(left)) && partyKey(left) === partyKey(right);
const textKey = value => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
const itemKey = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
const number = value => value === null || value === undefined || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
function physicalLedgerQuantity(transaction) {
  const quantity = number(transaction.dispatchQty);
  const effective = number(transaction.effectiveQty);
  if (['Invoice', 'Delivery Note'].includes(transaction.dispatchType)
    && (!(quantity > 0) || !Number.isFinite(effective) || effective !== quantity))
    throw fail(`ERP transaction ${transaction.id}: physical dispatch quantity ${transaction.dispatchQty} and effective quantity ${transaction.effectiveQty ?? 'unavailable'} do not reconcile. Correct the existing ERP entry before posting more on this order; do not dispatch it again.`);
  return number(transaction.effectiveQty ?? transaction.dispatchQty);
}
export const postingRuleId = rule => createHash('sha256').update(JSON.stringify([rule.companyKey, staticDispatchPartyKey(rule.partyName), textKey(rule.itemName), String(rule.jobCardNo || '')])).digest('hex');
function defaults(companyKey) {
  return [['Penguin Random House India Pvt. Ltd.', 5], ['Surbhi Agencies', 10]].map(([partyName, tolerancePercent]) => {
    const rule = { companyKey, partyName, tolerancePercent, active: true, version: 1, origin: 'business-instruction-2026-11-22' };
    return { ...rule, _id: postingRuleId(rule) };
  });
}
export async function listPostingRules(db, { companyKey, includeInactive = false } = {}) {
  if (!String(companyKey || '').trim()) throw fail('A company is required for posting rules.');
  const saved = await db.collection('dispatch_posting_rules').find({ companyKey }).limit(501).toArray();
  if (saved.length > 500) throw fail('Posting rule limit exceeded; narrow the company rules.');
  const all = new Map(defaults(companyKey).map(rule => [rule._id, rule]));
  saved.forEach(rule => all.set(rule._id, rule));
  return [...all.values()].filter(rule => includeInactive || rule.active);
}
export async function setPostingRule(db, input, actor) {
  if (!String(input.companyKey || '').trim() || !partyKey(input.partyName) || !String(input.note || '').trim()
    || !Number.isFinite(input.tolerancePercent) || input.tolerancePercent < 0 || input.tolerancePercent > 100
    || typeof input.active !== 'boolean') throw fail('Company, exact client, 0–100% tolerance, active switch and audit note are required.');
  const rule = { companyKey: input.companyKey, partyName: input.partyName.trim(), itemName: input.itemName?.trim() || '',
    jobCardNo: input.jobCardNo || null, tolerancePercent: input.tolerancePercent, active: input.active };
  const _id = postingRuleId(rule);
  const saved = await db.collection('dispatch_posting_rules').findOne({ _id });
  const before = saved || defaults(input.companyKey).find(row => row._id === _id);
  if (input.version !== Number(before?.version || 0)) throw fail('Posting rule changed. Read its current version before updating.');
  const next = { ...rule, _id, version: input.version + 1, updatedAt: new Date(), updatedBy: actor,
    history: [...(saved?.history || []), { before: before ? { tolerancePercent: before.tolerancePercent, active: before.active, version: before.version } : null,
      version: input.version + 1, tolerancePercent: rule.tolerancePercent, active: rule.active, actor, at: new Date(), note: input.note }] };
  if (!saved) {
    try { await db.collection('dispatch_posting_rules').insertOne(next); }
    catch (error) { if (error.code === 11000) throw fail('Posting rule changed. Read its current version before updating.'); throw error; }
  } else {
    const { _id: ignored, ...fields } = next;
    void ignored;
    const changed = await db.collection('dispatch_posting_rules').updateOne({ _id, version: saved.version }, { $set: fields });
    if (!changed.modifiedCount) throw fail('Posting rule changed. Read its current version before updating.');
  }
  await requestDispatchPolicyRecheck(db, { companyKey: input.companyKey });
  return next;
}
export function matchingPostingRule(rules, source, order) {
  // A rule can never authorize a different buyer, even if order matching was fuzzy.
  if (!partyKey(source.partyName) || partyKey(source.partyName) !== partyKey(order.partyName)) return null;
  const matches = rules.filter(rule => rule.active && partyKey(rule.partyName) === partyKey(source.partyName)
    && (!rule.itemName || textKey(rule.itemName) === textKey(order.itemName))
    && (!rule.jobCardNo || String(rule.jobCardNo) === String(order.jobCardNo)));
  matches.sort((a, b) => (Boolean(b.itemName) + Boolean(b.jobCardNo)) - (Boolean(a.itemName) + Boolean(a.jobCardNo)));
  if (matches.length > 1 && Boolean(matches[0].itemName) + Boolean(matches[0].jobCardNo) === Boolean(matches[1].itemName) + Boolean(matches[1].jobCardNo)) {
    // Equal specificity uses the stricter allowance; never depend on DB ordering.
    const specificity = Boolean(matches[0].itemName) + Boolean(matches[0].jobCardNo);
    return matches.filter(rule => Boolean(rule.itemName) + Boolean(rule.jobCardNo) === specificity).sort((a, b) => a.tolerancePercent - b.tolerancePercent)[0];
  }
  return matches[0] || null;
}
export function postingCapacity(source, order, requestedQty, rules, transactions = [], overrides = {}) {
  if (!postingPartyMatches(source.partyName, order.partyName)) throw fail(`Wrong party for ERP order ${order.id}: source buyer "${source.partyName || 'missing'}"; ERP buyer "${order.partyName || 'missing'}". Verify the buyer mapping; a posting rule cannot lift this check.`);
  const orderQty = number(order.orderQty), pending = number(order.pendingQty);
  if (!(orderQty > 0) || !Number.isFinite(pending) || !(requestedQty > 0)) throw fail(`ERP order ${order.id} quantity or pending balance cannot be verified.`);
  const ledger = transactions.filter(tx => tx.dispatchType !== 'Only for Invoice' && (tx.dispatchOrderId != null
    ? String(tx.dispatchOrderId) === String(order.id)
    : String(tx.jobCardNo) === String(order.jobCardNo) && textKey(tx.itemName) === textKey(order.itemName)
      && partyKey(tx.partyName) === partyKey(order.partyName) && textKey(tx.poNo) === textKey(order.poNo)));
  const seen = new Set();
  const ledgerQty = ledger.reduce((sum, tx) => {
    if (tx.id == null || seen.has(String(tx.id))) throw fail('ERP cumulative dispatch identity is missing or repeated.');
    seen.add(String(tx.id));
    const qty = physicalLedgerQuantity(tx);
    if (!Number.isFinite(qty)) throw fail('ERP cumulative dispatch quantity cannot be verified.');
    return sum + qty;
  }, 0);
  const dispatchedQty = Math.max(0, orderQty - pending, ledgerQty);
  const rule = matchingPostingRule(rules, source, order);
  const limitQty = orderQty * (1 + (rule?.tolerancePercent || 0) / 100);
  const projectedQty = dispatchedQty + requestedQty;
  const manualQuantityException = overrides.confirmQuantityException === true;
  if (!manualQuantityException && projectedQty > limitQty + 0.000001) throw fail(`ERP order ${order.id}: ordered ${orderQty}, dispatched ${dispatchedQty}, requested ${requestedQty}, projected ${projectedQty}; allowed ${limitQty} (${rule?.tolerancePercent || 0}% tolerance).`);
  return { orderId: order.id, orderQty, dispatchedQty, requestedQty, projectedQty, limitQty,
    ruleId: rule?._id || null, ruleVersion: rule?.version || null, tolerancePercent: rule?.tolerancePercent || 0,
    manualQuantityException, isAdhoc: projectedQty > orderQty + 0.000001, checkedAt: new Date() };
}

export function postingAllocationKey(payload) {
  if (payload._nonJobPolicy && payload.isAdhoc === true && !Number(payload.jobCardNo)
    && partyKey(payload.partyName) === partyKey(payload._nonJobPolicy.partyName)
    && itemKey(payload.itemName) === itemKey(payload._nonJobPolicy.itemName))
    return `non-job:${partyKey(payload.partyName)}:${itemKey(payload.itemName)}`;
  if (payload.dispatchOrderId) return String(payload.dispatchOrderId);
  const fms = payload._fmsAllocation;
  const legacyPreviousYear = fms?.legacyPreviousYear === true && fms.jobCardId == null && payload.jobCardId == null;
  if (!Number.isSafeInteger(fms?.id) || fms.id <= 0 || (!legacyPreviousYear && !(Number(payload.jobCardId) > 0))
    || (!legacyPreviousYear && Number(fms.jobCardId) !== Number(payload.jobCardId)) || Number(fms.jobNo) !== Number(payload.jobCardNo)
    || !fms.serialNumber || itemKey(fms.itemName) !== itemKey(payload.itemName))
    throw fail('A verified FMS item or ERP order is required to identify this dispatch.');
  return `fms:${fms.id}`;
}

export function fmsPostingCapacity(source, fms, requestedQty, rules, transactions = [], overrides = {}) {
  const orderQty = number(fms.qty);
  if (!(orderQty > 0) || !(requestedQty > 0)) throw fail('FMS quantity cannot be verified.');
  const ledger = transactions.filter(tx => tx.dispatchType !== 'Only for Invoice'
    && (tx.jobCardId != null ? Number(tx.jobCardId) === Number(fms.jobCardId) : Number(tx.jobCardNo) === Number(fms.jobNo))
    && itemKey(tx.itemName) === itemKey(fms.itemName)
    && (postingPartyMatches(tx.partyName, fms.partyName) || postingPartyMatches(tx.partyName, source.partyName))
    && (!tx.serialNumber || Number(tx.serialNumber) === Number(fms.serialNumber)));
  const seen = new Set();
  const dispatchedQty = ledger.reduce((sum, tx) => {
    if (tx.id == null || seen.has(String(tx.id))) throw fail('FMS dispatch history has missing or repeated transaction identities.');
    seen.add(String(tx.id));
    if (fms.sharedProduct && !tx.serialNumber) throw fail('Existing ERP history cannot be allocated to this FMS S.No. Verify the repeated product allocations before posting.');
    const qty = physicalLedgerQuantity(tx);
    if (!Number.isFinite(qty)) throw fail('FMS cumulative dispatch quantity cannot be verified.');
    return sum + qty;
  }, 0);
  const rule = matchingPostingRule(rules, source, { partyName: source.partyName, itemName: fms.itemName, jobCardNo: fms.jobNo });
  const limitQty = orderQty * (1 + (rule?.tolerancePercent || 0) / 100), projectedQty = dispatchedQty + requestedQty;
  const manualQuantityException = overrides.confirmQuantityException === true;
  if (!manualQuantityException && projectedQty > limitQty + 0.000001) throw fail(`FMS JC ${fms.jobNo} / S.No ${fms.serialNumber}: ordered ${orderQty}, dispatched ${dispatchedQty}, requested ${requestedQty}, projected ${projectedQty}; allowed ${limitQty}.`);
  return { allocationKey: `fms:${fms.id}`, fmsItemId: fms.id, orderQty, dispatchedQty, requestedQty, projectedQty, limitQty,
    ruleId: rule?._id || null, ruleVersion: rule?.version || null, tolerancePercent: rule?.tolerancePercent || 0,
    manualQuantityException, isAdhoc: projectedQty > orderQty + 0.000001, checkedAt: new Date() };
}

// Serialize capacity checks and ERP writes across vouchers sharing an order.
export async function withPostingOrderLocks(db, companyKey, payloads, work) {
  const keys = [...new Set(payloads.flatMap(p => {
    const key = p.dispatchType === 'Only for Invoice' && !p.dispatchOrderId && !p._fmsAllocation
      ? `billing:${p.invoiceNo}` : postingAllocationKey(p);
    const allocation = `${companyKey}:${key}`;
    // The same FMS product can also have an order-backed posting elsewhere.
    return p.jobCardNo && p.itemName ? [allocation, `${companyKey}:item:${Number(p.jobCardNo)}:${itemKey(p.itemName)}`] : [allocation];
  }))].sort();
  const token = randomUUID(), held = [];
  try {
    for (const _id of keys) {
      const lease = { _id, token, expiresAt: new Date(Date.now() + 5 * 60_000) };
      try { await db.collection('dispatch_order_locks').insertOne(lease); }
      catch (error) {
        if (error.code !== 11000) throw error;
        const taken = await db.collection('dispatch_order_locks').findOneAndUpdate({ _id, expiresAt: { $lt: new Date() } }, { $set: { token, expiresAt: lease.expiresAt } }, { returnDocument: 'after' });
        if (!taken) throw fail('Another dispatch is checking this order. Recheck before retrying.');
      }
      held.push(_id);
    }
    return await work();
  } finally {
    for (const _id of held) await db.collection('dispatch_order_locks').deleteOne({ _id, token });
  }
}
