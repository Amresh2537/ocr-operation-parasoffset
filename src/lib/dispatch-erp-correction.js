import "server-only";
import { createHash } from 'node:crypto';
import { getDispatchTransactionById, getFmsEntryById, patchDispatchTransaction, patchFmsSerialNumber, dispatchWritesEnabled, findErpJobCards, listDispatchOrders, listDispatchTransactions } from './dispatch-erp-client.js';
import { normalizeJobCard } from './job-card-match.mjs';
import { withPostingOrderLocks } from './dispatch-posting-rules.mjs';

const fail = message => Object.assign(new Error(message), { status: 409 });
const text = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const transactionFields = ['id', 'challanNo', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'partyName', 'itemName',
  'itemCode', 'dispatchDate', 'dispatchType', 'dispatchQty', 'effectiveQty', 'orderQty', 'rate', 'jobValue',
  'poNo', 'invoiceNo', 'dnNo', 'linkedDnNos', 'isBillable', 'isAdhoc'];
const fmsFields = ['id', 'jobNo', 'jobCardId', 'serialNumber', 'partyName', 'itemName', 'itemCode', 'qty', 'poNumber', 'date'];
const snapshot = (kind, row) => Object.fromEntries((kind === 'fms' ? fmsFields : transactionFields).map(key => [key, row[key] ?? null]));
const read = input => input.kind === 'fms' ? getFmsEntryById(input.erpId) : getDispatchTransactionById(input.erpId);
function validate(input) {
  if (!['transaction', 'fms'].includes(input.kind) || !Number.isSafeInteger(input.erpId) || input.erpId <= 0)
    throw fail('Provide a correction kind and positive ERP database ID.');
  const patch = input.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) throw fail('A correction patch is required.');
  const allowed = input.kind === 'fms' ? ['serialNumber'] : ['isBillable', 'challanNo', 'jobCardNo', 'jobCardId'];
  if (Object.keys(patch).some(key => !allowed.includes(key))) throw fail('This workflow supports billing, challan/JOB identity or FMS S.No corrections only.');
  if ('isBillable' in patch && (typeof patch.isBillable !== 'boolean' || Object.keys(patch).length !== 1))
    throw fail('Send only a JSON boolean isBillable for a billing correction.');
  if ('challanNo' in patch && (typeof patch.challanNo !== 'string' || !patch.challanNo.trim() || patch.challanNo.length > 300)) throw fail('A nonempty challan number of at most 300 characters is required.');
  for (const key of ['serialNumber', 'jobCardNo', 'jobCardId']) if (key in patch && (!Number.isSafeInteger(patch[key]) || patch[key] <= 0))
    throw fail(`${key} must be a positive integer.`);
  if (('jobCardNo' in patch) !== ('jobCardId' in patch)) throw fail('Supply both the target JOB number and Job Card database ID.');
}

// Correcting a source S.No and renumbering an ERP FMS master are different
// actions. This explicit workflow never turns a source correction into a master edit.
export async function previewErpCorrection(input) {
  validate(input);
  const row = await read(input);
  if (!row) throw fail('The existing ERP record was not found. No replacement may be created.');
  if (input.kind === 'transaction' && (typeof row.isBillable !== 'boolean' || typeof row.isAdhoc !== 'boolean'
    || !row.partyName || !row.itemName)) throw fail('The ERP record lacks verified billing or identity fields.');
  if (input.kind === 'fms' && (!row.partyName || !row.itemName || !Number.isSafeInteger(Number(row.serialNumber)) || Number(row.serialNumber) <= 0))
    throw fail('The FMS record lacks verified identity fields.');
  const baseline = snapshot(input.kind, row);
  let destinationOrder = null;
  if ('jobCardId' in input.patch) {
    const cards = (await findErpJobCards(String(input.patch.jobCardNo))).map(normalizeJobCard)
      .filter(card => Number(card.cardId) === input.patch.jobCardId && card.jobCardNumber === input.patch.jobCardNo);
    if (cards.length !== 1 || !text(cards[0].clientName) || text(cards[0].clientName) !== text(row.partyName)
      || !cards[0].names.some(name => text(name) === text(row.itemName))) throw fail('The target Job Card must uniquely match the same party and item.');
    const orders = (await listDispatchOrders({ jobCardNo: input.patch.jobCardNo })).filter(order =>
      Number(order.jobCardNo) === input.patch.jobCardNo && Number(order.jobCardId) === input.patch.jobCardId
      && text(order.partyName) === text(row.partyName) && text(order.itemName) === text(row.itemName));
    if (row.isAdhoc || row.dispatchType === 'Material Return') throw fail('Adhoc and return JOB reassignment requires separate order reconciliation; no override is inferred.');
    if (orders.length !== 1) throw fail('A unique matching destination dispatch order is required.');
    destinationOrder = { id: orders[0].id, dispatchQty: orders[0].dispatchQty, pendingQty: orders[0].pendingQty, orderQty: orders[0].orderQty };
    const ledger = await listDispatchTransactions({ jobCardNo: input.patch.jobCardNo });
    const otherQty = ledger.filter(tx => String(tx.id) !== String(row.id) && String(tx.dispatchOrderId) === String(destinationOrder.id))
      .reduce((sum, tx) => {
        const quantity = Number(tx.effectiveQty);
        if (tx.effectiveQty == null || !Number.isFinite(quantity) || quantity < 0) throw fail('Destination dispatch quantities cannot be verified.');
        return sum + quantity;
      }, 0);
    const moving = Number(row.effectiveQty);
    const ownQty = String(row.dispatchOrderId) === String(destinationOrder.id) ? moving : 0;
    if (row.effectiveQty == null || !Number.isFinite(moving) || moving < 0
      || !['orderQty', 'dispatchQty', 'pendingQty'].every(key => destinationOrder[key] != null && Number.isFinite(Number(destinationOrder[key])))
      || Math.max(otherQty, Number(destinationOrder.dispatchQty) - ownQty) + moving > Number(destinationOrder.orderQty)
      || (String(row.dispatchOrderId) !== String(destinationOrder.id) && moving > Number(destinationOrder.pendingQty)))
      throw fail('The destination order cannot accept the existing physical quantity. Reconcile its capacity first.');
  }
  const patch = Object.fromEntries(Object.entries(input.patch).sort(([a], [b]) => a.localeCompare(b)));
  const token = hash([input.kind, input.erpId, baseline, patch, destinationOrder]);
  return { kind: input.kind, erpId: input.erpId, baseline, patch, destinationOrder, token,
    unchanged: Object.entries(patch).every(([key, value]) => baseline[key] === value) };
}

function view(operation) {
  return { operationId: operation._id, kind: operation.kind, erpId: operation.erpId, status: operation.status,
    baseline: operation.baseline, patch: operation.patch, verified: operation.verified || null, reason: operation.reason || '' };
}

export async function verifyErpCorrection(db, operationId) {
  if (!/^[a-f0-9]{64}$/.test(String(operationId))) throw fail('A valid correction operation ID is required.');
  const operations = db.collection('dispatch_erp_corrections');
  const operation = await operations.findOne({ _id: operationId });
  if (!operation) throw fail('Correction operation not found.');
  if (['VERIFIED', 'REJECTED'].includes(operation.status)) return view(operation);
  let verified, reason = 'The existing ERP record does not match the saved correction. Verify again; do not resend.';
  try {
    const row = await read(operation);
    if (row) {
      const expected = { ...operation.baseline, ...operation.patch };
      if (operation.destinationOrder) expected.dispatchOrderId = operation.destinationOrder.id;
      const current = snapshot(operation.kind, row);
      // Primary-key verification includes unchanged quantities, values and links.
      if (Object.keys(expected).every(key => current[key] === expected[key])) verified = current;
    }
  } catch { reason = 'ERP readback is unavailable. The correction outcome is unknown; verify again without resending.'; }
  const fields = { status: verified ? 'VERIFIED' : 'VERIFICATION_REQUIRED', verified: verified || null, reason: verified ? '' : reason, checkedAt: new Date() };
  await operations.updateOne({ _id: operationId }, { $set: fields });
  if (verified) await db.collection('dispatch_erp_correction_locks').deleteOne({ _id: `${operation.kind}:${operation.erpId}`, operationId });
  return view({ ...operation, ...fields });
}

export async function applyErpCorrection(db, input, actor) {
  validate(input);
  if (!actor?.userId || input.approved !== true || !String(input.note || '').trim()) throw fail('An authenticated reviewer, explicit approval and correction note are required.');
  if (!dispatchWritesEnabled()) throw fail('ERP writes are disabled.');
  if (!/^[a-f0-9]{64}$/.test(String(input.token))) throw fail('Preview this correction first.');
  const operationId = hash([input.kind, input.erpId, input.token]);
  const prior = await db.collection('dispatch_erp_corrections').findOne({ _id: operationId });
  if (prior) return verifyErpCorrection(db, operationId);
  const preview = await previewErpCorrection(input);
  if (preview.token !== input.token) throw fail('ERP data changed since preview. Review a fresh preview before correcting it.');
  const work = async () => {
    const fresh = await previewErpCorrection(input);
    if (fresh.token !== input.token) throw fail('ERP data changed while acquiring the correction lock. Preview again.');
    const lockId = `${input.kind}:${input.erpId}`;
    try { await db.collection('dispatch_erp_correction_locks').insertOne({ _id: lockId, operationId, at: new Date() }); }
    catch (error) { if (error.code === 11000) throw fail('Another correction owns this ERP record. Verify that operation before editing again.'); throw error; }
    const operation = { ...preview, _id: operationId, actor, note: input.note, at: new Date(), status: 'VERIFICATION_REQUIRED' };
    try { await db.collection('dispatch_erp_corrections').insertOne(operation); }
    catch (error) {
      await db.collection('dispatch_erp_correction_locks').deleteOne({ _id: lockId, operationId });
      throw error;
    }
    // Persisted intent precedes the single PATCH. Neither retries nor verify
    // calls replay an uncertain write, including after process interruption.
    if (!preview.unchanged) {
      try {
        if (input.kind === 'fms') await patchFmsSerialNumber(input.erpId, preview.patch.serialNumber, { idempotencyKey: operationId });
        else await patchDispatchTransaction(input.erpId, preview.patch, { idempotencyKey: operationId });
      } catch (error) {
        if (error.status >= 400 && error.status < 500 && !error.unknownOutcome) {
          const fields = { status: 'REJECTED', reason: String(error.message).slice(0, 1000) };
          await db.collection('dispatch_erp_corrections').updateOne({ _id: operationId }, { $set: fields });
          await db.collection('dispatch_erp_correction_locks').deleteOne({ _id: lockId, operationId });
          return view({ ...operation, ...fields });
        }
      }
    }
    return verifyErpCorrection(db, operationId);
  };
  if (preview.destinationOrder) {
    if (!String(input.companyKey || '').trim()) throw fail('The source companyKey is required to lock orders for JOB reassignment.');
    const ids = [...new Set([preview.baseline.dispatchOrderId, preview.destinationOrder.id].filter(Boolean))];
    return withPostingOrderLocks(db, input.companyKey, ids.map(dispatchOrderId => ({ dispatchOrderId })), work);
  }
  return work();
}
