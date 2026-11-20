import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { evaluateDispatchRules, recordedDeliveryForSource, transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = { voucherNumber: 'POPL/353/26-27', voucherTypeName: 'Delivery Challan', voucherDate: '2026-05-29',
  challanNo: '11676', partyName: 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD., DELHI', itemName: 'PRINTED SHEETS',
  description: 'MIKASA SHADE CARD\n4+0 (CTP OLD)\n3 FRAME X 7500', quantity: 7500 };
const transaction = { id: 1241, challanNo: '11676', dnNo: 'POPL/353/26-27', invoiceNo: '', dispatchDate: '2026-05-29',
  partyName: 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD.', itemName: 'MIKASA 1MM SHADE CARD', jobCardNo: 112,
  dispatchOrderId: 235, dispatchQty: '7500', dispatchType: 'Delivery Note' };
const evaluate = (changes = {}, transactions = [transaction], siblingSources = []) => evaluateDispatchRules({
  source: { ...source, ...changes }, transactions, siblingSources, strictDocument: true,
});

test('existing DN allocation uses exact document/party/date/quantity and printed product words, without requiring an open order', () => {
  const result = evaluate();
  assert.equal(result.outcome, 'ALREADY_RECORDED');
  assert.equal(result.existingTransaction.id, 1241);
  assert.equal(result.payloads[0].dispatchOrderId, 235, 'Order ID must not become the transaction ID');
  assert.equal(result.payloads[0].jobCardNo, 112);
  assert.equal(result.payloads[0].dnNo, source.voucherNumber);
  assert.equal(source.jobReference, undefined, 'Do not invent printed Tally evidence');
});

test('DN reconciliation fails closed for conflicting identities, quantities, parties, printed dimensions and serials', () => {
  for (const changes of [{ voucherNumber: 'POPL/354/26-27' }, { challanNo: '11677' }, { voucherDate: '2026-05-30' },
    { quantity: 7499 }, { jobReference: '113' }, { serialReference: '10' }, { orderId: 999 },
    { partyName: 'Other Buyer' }, { description: '' }, { description: 'MIKASA 1.25MM SHADE CARD' },
    { description: 'MIKASA 1.25MM SHADE CARD\n1MM 7500' }, { description: 'MIKASA 1MM / 1.25MM SHADE CARD' }, { voucherTypeName: 'Sales' }]) {
    assert.notEqual(evaluate(changes).outcome, 'ALREADY_RECORDED', JSON.stringify(changes));
  }
  assert.equal(recordedDeliveryForSource(source, [transaction], null), null, 'Sibling context is mandatory');
  assert.notEqual(evaluate({}, [{ ...transaction, id: undefined }]).outcome, 'ALREADY_RECORDED');
});

test('verified legacy sibling allocations preserve ERP effective quantity without inventing a missing value', () => {
  for (const effectiveQty of [undefined, '7500']) {
    const stored = { ...transaction, effectiveQty };
    const result = evaluate({}, [stored]);
    assert.equal(result.outcome, 'ALREADY_RECORDED');
    assert.equal(result.payloads[0].effectiveQty, effectiveQty);
    assert.equal(transactionMatchesPayload(stored, result.payloads[0], { strictDocument: true }), true);
    if (effectiveQty !== undefined) {
      assert.equal(transactionMatchesPayload({ ...stored, effectiveQty: '7400' }, result.payloads[0], { strictDocument: true }), false);
    }
  }
});

test('one ERP delivery cannot satisfy two competing source lines, and two ERP matches remain ambiguous', () => {
  assert.notEqual(evaluate({}, [transaction], [{ ...source }]).outcome, 'ALREADY_RECORDED');
  assert.notEqual(evaluate({}, [transaction, { ...transaction, id: 1242 }]).outcome, 'ALREADY_RECORDED');
  assert.equal(evaluate({}, [transaction], [{ ...source, description: 'GREEN LAM MINI SHADE CARD', quantity: 6000 }]).outcome, 'ALREADY_RECORDED');
});

test('packing counts cannot provide a missing grade in the printed product title', () => {
  const tx = { ...transaction, itemName: 'AA SERIES HISTORY 6' };
  assert.notEqual(evaluate({ description: 'AA SERIES HISTORY 7\n6 CRTN X 1250' }, [tx]).outcome, 'ALREADY_RECORDED');
  assert.notEqual(evaluate({ description: 'AA SERIES HISTORY\n6 CRTN X 1250' }, [tx]).outcome, 'ALREADY_RECORDED');
  assert.equal(evaluate({ description: 'AA SERIES HISTORY 6\n6 CRTN X 1250' }, [tx]).outcome, 'ALREADY_RECORDED');
});

test('application persists the verified DN allocation for safe sibling and later invoice checks without resending it', async () => {
  const line = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'dn353', sourcePresent: true,
    processingState: 'REVIEW_REQUIRED', version: 1, syncMode: 'LIVE', reportOnly: false };
  const db = memorySaveDb({ dispatch_lines: [line] });
  let writes = 0;
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async () => [transaction],
    lookupCandidatesForLine: async () => { assert.fail('An existing DN must not require open-order lookup'); },
    appendDispatchAudit: async () => {}, dispatchWritesEnabled: () => true,
    recordDispatchPayloads: async () => { writes++; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await evaluateDispatchLine(db, line._id, { autoPost: true, strictDocument: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.equal(line.erpTransactionId, 1241);
  assert.equal(line.proposedPayloads[0].dispatchOrderId, 235);
  assert.equal(writes, 0);
});

test('order fallback cannot bypass the one-to-one allocation check for competing delivery lines', async () => {
  const line = { ...source, itemName: transaction.itemName, jobReference: '112', _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'dn353', sourcePresent: true, processingState: 'REVIEW_REQUIRED', version: 1 };
  const sibling = { ...line, _id: new ObjectId() };
  const db = memorySaveDb({ dispatch_lines: [line, sibling] });
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async () => [transaction],
    lookupCandidatesForLine: async () => ({ orders: [{ id: 235, jobCardNo: 112, itemName: transaction.itemName, partyName: transaction.partyName, orderQty: 20000, pendingQty: 20000 }], jobCards: [], jobEntries: [] }),
    checkDispatchDuplicate: async () => ({ challanExists: true }),
    appendDispatchAudit: async () => {}, dispatchWritesEnabled: () => false,
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await evaluateDispatchLine(db, line._id, { autoPost: false, strictDocument: true });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.erpTransactionId, undefined);
});
