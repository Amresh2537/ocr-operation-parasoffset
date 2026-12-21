import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = { voucherNumber: '29/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-04-04',
  challanNo: '10965', jobReference: '2185', quantity: 2500, itemName: 'PRINTED TAGS',
  description: 'MAN TOP KOOTONS\n1 B X 2500', partyName: 'Knit India Apparel Pvt. LTD.' };
const order = { id: 54, jobCardNo: 2185, itemName: 'TAG KOOTONS', partyName: 'Knit India Aparel Pvt Ltd.(Sheikh Brothers)', orderQty: '56100', pendingQty: '7200' };
const transaction = { ...order, id: 59, invoiceNo: '29/2026-27', challanNo: '10965', dispatchQty: '2500', dispatchDate: '2026-04-04' };
const alternatives = [order, { ...order, id: 452, itemName: 'TAG WILD MUSK' }, { ...order, id: 453, itemName: 'TAG WILD MUSK BLUE' }];

test('a differently spelled ERP party remains held while preserving the existing tag dispatch identity', () => {
  const result = evaluateDispatchRules({ source, transactions: [transaction], strictDocument: true });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.ok(result.flags.some(flag => flag.code === 'party_name_mismatch' && flag.severity === 'block'));
  assert.equal(result.existingTransaction.id, 59);
  assert.equal(result.payloads.length, 0, 'do not resend the existing physical dispatch');
});

test('a new tag dispatch finds the unique product but still needs its differently spelled buyer verified', () => {
  const result = evaluateDispatchRules({ source, orders: alternatives, strictDocument: true });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.ok(result.flags.some(flag => flag.code === 'party_name_mismatch' && flag.severity === 'block'));
  assert.equal(result.payloads[0].dispatchOrderId, 54);
  assert.equal(result.payloads[0].dispatchQty, '2500');
});

test('tag plural normalization cannot waive transaction identity, product or quantity', () => {
  for (const change of [{ invoiceNo: '30/2026-27' }, { challanNo: '10966' }, { jobCardNo: 2186 },
    { dispatchQty: '2499' }, { itemName: 'TAG WILD MUSK' }, { itemName: 'TAG KOOTONS BLUE' }]) {
    const result = evaluateDispatchRules({ source, transactions: [{ ...transaction, ...change }], strictDocument: true });
    assert.notEqual(result.outcome, 'ALREADY_RECORDED', JSON.stringify(change));
  }
  const generic = evaluateDispatchRules({ source: { ...source, description: '' }, transactions: [transaction], strictDocument: true });
  assert.notEqual(generic.outcome, 'ALREADY_RECORDED');
});

test('newly matched tag dispatch still holds excess pending quantity', () => {
  const result = evaluateDispatchRules({ source: { ...source, partyName: order.partyName }, orders: alternatives.map(item => ({ ...item, pendingQty: '0' })), strictDocument: true });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.ok(result.flags.some(flag => flag.code === 'qty_exceeds_pending' && flag.severity === 'block'));
});

test('two otherwise identical ERP tag transactions require review', () => {
  const result = evaluateDispatchRules({ source,
    transactions: [transaction, { ...transaction, id: 60 }], strictDocument: true });
  assert.notEqual(result.outcome, 'ALREADY_RECORDED');
});

test('tag reconciliation persists verified ERP identity without order lookups or a resend', async () => {
  const line = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'tag-29',
    processingState: 'REVIEW_REQUIRED', version: 1, syncMode: 'LIVE', reportOnly: false };
  const db = memorySaveDb({ dispatch_lines: [line] });
  const events = [];
  const unexpected = async () => { assert.fail('Existing tag dispatch must not look up orders or write ERP'); };
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async query => [transaction].filter(tx => Object.entries(query).every(([key,value]) => String(tx[key]) === String(value))),
    lookupCandidatesForLine: unexpected, checkDispatchDuplicate: unexpected,
    recordDispatchPayloads: unexpected, dispatchWritesEnabled: () => true,
    appendDispatchAudit: async (_db, _line, event) => events.push(event),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await evaluateDispatchLine(db, line._id, { autoPost: true, strictDocument: true });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(line.erpTransactionId, 59);
  assert.equal(line.existingDispatch.challanNo, '10965');
  assert.equal(line.proposedPayloads.length, 0);
  assert.ok(line.verifiedAt instanceof Date);
  assert.equal(events.length, 1);
  assert.equal(events[0].resolved, false);
});
