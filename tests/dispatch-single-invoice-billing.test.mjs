import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

async function harness({ linked = false, ambiguous = false, verifiedDn = false } = {}) {
  const base = { companyKey: 'paras', voucherGuid: 'invoice-2745', voucherNumber: '2745/2026-27',
    voucherTypeName: 'GST SALE', voucherDate: '2026-12-03', partyName: 'Buyer', jobReference: '29', serialReference: '101',
    sourcePresent: true, version: 1, sourceAlterId: 1, processingState: 'REVIEW_REQUIRED', reportOnly: true,
    challanNo: '2000', linkedDnNos: linked ? 'DN/1' : '', attemptId: null, erpTransactionId: null };
  const rows = [
    { ...base, _id: new ObjectId(), sourceLineIndex: 0, itemName: 'Job work', quantity: 4050, rate: '0.38', amount: '1539' },
    { ...base, _id: new ObjectId(), sourceLineIndex: 1, itemName: 'GRANING CHARGES', quantity: 4050, amount: '567' },
    { ...base, _id: new ObjectId(), sourceLineIndex: 2, itemName: 'Bundle', quantity: 8, amount: '48' },
  ];
  if (ambiguous) rows.push({ ...rows[0], _id: new ObjectId(), sourceLineIndex: 3 });
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: base.companyKey,
    voucherGuid: base.voucherGuid, lines: rows.map(row => ({ itemName: row.itemName, quantity: row.quantity })) }] });
  db.client = { startSession: () => ({ withTransaction: async action => action(), endSession: async () => {} }) };
  const order = { id: 1, jobCardNo: 29, jobCardId: 100, partyName: 'Buyer', itemName: 'Job work', orderQty: '10000', pendingQty: '10000' };
  const entry = { id: 5, jobNo: 29, serialNumber: 101, jobCardId: 100, partyName: 'Buyer', itemName: 'Job work', qty: '10000', date: '01/11/2026' };
  const transactions = [];
  const patches = [];
  if (verifiedDn) {
    const payload = { challanNo: '2000', dispatchDate: '2026-12-02', dispatchQty: '4050', effectiveQty: '4050',
      partyName: 'Buyer', itemName: 'Job work', jobCardNo: 29, jobCardId: 100, dispatchOrderId: 1,
      dispatchType: 'Delivery Note', dnNo: 'DN/1', invoiceNo: '', isBillable: false, isAdhoc: false };
    transactions.push({ ...payload, id: 90 });
    db.state.dispatch_documents.push({ _id: new ObjectId(), companyKey: base.companyKey, voucherGuid: 'dn-1', voucherNumber: 'DN/1',
      voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-02' });
    db.state.dispatch_lines.push({ ...rows[0], _id: new ObjectId(), voucherGuid: 'dn-1', voucherNumber: 'DN/1', voucherTypeName: 'Delivery Challan',
      voucherDate: '2026-12-02', linkedDnNos: '', quantityRole: 'physical_item', processingState: 'POSTED',
      erpTransactionId: 90, proposedPayloads: [payload], writePayloads: [payload], erpTransactions: transactions });
  }
  const sent = [];
  let directWrites = 0;
  const services = {
    database: async () => db, canAccessDispatch: async () => true,
    erpSession: async () => ({ user: { userId: 'reviewer' } }),
    errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
    getDispatchTransactionById: async id => structuredClone(transactions.find(tx => Number(tx.id) === Number(id))),
    appendDispatchAudit: async () => {},
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
    lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [entry] }),
    findErpJobCards: async () => [{ jobCardNumber: 29 }], findFmsEntries: async () => [entry], listDispatchOrders: async () => [order],
    listDispatchTransactions: async filter => transactions.filter(tx => (!filter.invoiceNo || tx.invoiceNo === filter.invoiceNo)
      && (!filter.dnNo || tx.dnNo === filter.dnNo)),
    getDispatchTransaction: async () => null, checkDispatchDuplicate: async () => null,
    readDispatchTransactionDetails: async tx => tx,
    patchDispatchTransaction: async (id, patch) => { patches.push({ id, patch }); Object.assign(transactions.find(tx => tx.id === id), patch); },
    readDispatchItemBalance: async () => ({ dispatchedQty: transactions.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0) + sent.reduce((sum, payload) => sum + Number(payload.effectiveQty), 0) }),
    recordManualDispatchPayloads: async payloads => { directWrites++; sent.push(...payloads); return { status: 200 }; },
    recordDispatchPayloads: async payloads => { sent.push(...payloads); return { status: 200 }; },
    verifyDispatchPayloads: async payloads => ({ complete: sent.length > 0, verified: sent.length ? payloads.map(p => ({ ...p, id: 91 })) : [], missing: sent.length ? [] : payloads }),
  };
  const app = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', services, new Set([
    'src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/http.js',
    'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js',
  ]));
  const action = async (input, index = 0, previewed = false) => {
    if (input.action === 'save_to_erp' && !previewed && !['POSTED', 'ALREADY_RECORDED'].includes(rows[index].processingState)) {
      const preview = await action({ ...input, action: 'preview_manual', manualApproval: true }, index, true);
      if (preview.status !== 200) return preview;
      if (!preview.body.summary.canSubmit) return { status: 409, body: { error: preview.body.summary.issues.map(issue => issue.reason).join(' ') } };
      input = { ...input, version: preview.body.summary.version, summaryToken: preview.body.summary.token };
    }
    const response = await app.POST(new Request('http://local/api/dispatch/lines/test', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }), { params: Promise.resolve({ id: String(rows[index]._id) }) });
    return { status: response.status, body: await response.json() };
  };
  return { db, rows, app, action, sent, transactions, patches, directWrites: () => directWrites };
}

test('single-entry check prepares 2745 billing and displays its combined value without an ERP write', async () => {
  const h = await harness();
  const checked = await h.action({ action: 'evaluate' });
  assert.equal(checked.status, 200, checked.body.error);
  assert.equal(h.rows[0].invoiceBilling.jobValue, '2154.00');
  assert.equal(h.rows[0].proposedPayloads[0].effectiveQty, '4050');
  assert.equal(h.rows[1].quantityRole, 'charge_only');
  assert.equal(h.rows[2].quantityRole, 'charge_only');
  assert.equal(h.sent.length, 0);
  const response = await h.app.GET(new Request('http://local'), { params: Promise.resolve({ id: String(h.rows[0]._id) }) });
  assert.equal((await response.json()).invoiceBilling.jobValue, '2154.00');
});

test('a previously ready physical row is re-evaluated after its grouped billing is prepared', async () => {
  const h = await harness();
  h.rows[0].processingState = 'READY_TO_POST';
  h.rows[0].reportOnly = false;
  h.rows[0].syncMode = 'LIVE';
  h.rows[0].proposedPayloads = [{ jobValue: '1539.00', dispatchQty: '4050' }];
  const result = await h.action({ action: 'post', version: 1 });
  assert.equal(result.status, 200, result.body.error);
  assert.equal(result.body.state, 'POSTED');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].jobValue, '2154.00');
});

test('a standalone physical CARTON product is not blocked as a charge by its name', async () => {
  const h = await harness();
  h.db.state.dispatch_lines.splice(1);
  h.db.state.dispatch_documents[0].lines.splice(1);
  h.rows[0].itemName = 'CARTON';
  h.rows[0].description = 'Job work';
  h.rows[0].quantityRole = 'physical_item';
  const result = await h.action({ action: 'save_to_erp', version: 1, manualApproval: true });
  assert.equal(result.status, 200, result.body.error);
  assert.equal(result.body.state, 'POSTED');
  assert.equal(h.directWrites(), 1);
  assert.equal(h.sent[0].jobValue, '1539');
});

for (const manualApproval of [false, true]) test(`single-entry save (manual approval ${manualApproval}) posts one 4050-piece item worth 2154`, async () => {
  const h = await harness();
  const result = await h.action({ action: 'save_to_erp', version: 1, manualApproval,
    ...(manualApproval ? { corrections: { values: { quantity: '4050', jobCardNo: '29', serialReference: '101' }, quantitySplits: [] } } : {}) });
  assert.equal(result.status, 200, result.body.error);
  assert.equal(result.body.state, 'POSTED');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].dispatchQty, '4050');
  assert.equal(h.sent[0].jobValue, '2154.00');
  assert.equal(h.directWrites(), 0);
  const repeated = await h.action({ action: 'save_to_erp', version: result.body.version, manualApproval });
  assert.equal(repeated.status, 200, repeated.body.error);
  assert.equal(h.sent.length, 1, 'a completed grouped invoice is never resent');
});

test('single-entry submission rejects charge rows, stale versions and ambiguous allocations', async () => {
  const h = await harness();
  const stale = await h.action({ action: 'save_to_erp', version: 0 });
  assert.equal(stale.status, 409);
  assert.equal(h.rows[0].invoiceBilling, undefined);
  for (const index of [1, 2]) {
    const blocked = await h.action({ action: 'save_to_erp', version: h.rows[index].version, manualApproval: true }, index);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /charge line/);
  }
  assert.equal(h.sent.length, 0);
  const ambiguous = await harness({ ambiguous: true });
  const held = await ambiguous.action({ action: 'save_to_erp', version: 1 });
  assert.equal(held.status, 409);
  assert.equal(ambiguous.sent.length, 0);
});

test('grouped manual approval cannot bypass an unverified linked DN', async () => {
  const h = await harness({ linked: true });
  const result = await h.action({ action: 'save_to_erp', version: 1, manualApproval: true });
  assert.equal(result.status, 409);
  assert.equal(h.sent.length, 0);
  assert.equal(h.directWrites(), 0);
});

test('single grouped approval bills the existing verified delivery ID without creating another dispatch', async () => {
  const h = await harness({ linked: true, verifiedDn: true });
  const result = await h.action({ action: 'save_to_erp', version: 1, manualApproval: true });
  assert.equal(result.status, 200, result.body.error);
  assert.equal(result.body.state, 'POSTED');
  assert.equal(h.sent.length, 0);
  assert.equal(h.directWrites(), 0);
  assert.equal(h.patches.length, 1);
  assert.equal(h.patches[0].id, 90);
  assert.equal(h.transactions.length, 1);
  assert.equal(h.transactions[0].jobValue, '2154.00');
  assert.equal(h.transactions[0].invoiceNo, '2745/2026-27');
  assert.equal(h.transactions[0].effectiveQty, '4050');
  assert.equal(h.transactions[0].dispatchDate, '2026-12-02');
});
