import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDispatchValuePolicy, dispatchValueFields } from '../src/lib/dispatch-value-policy.mjs';
import { evaluateDispatchRules, transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { buildDispatchAmendment } from '../src/lib/dispatch-amendment.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const source = { voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1/26-27', companyKey: 'paras',
  voucherDate: '2026-11-30', partyName: 'Client', itemName: 'Book', quantity: 10, jobReference: '90', rate: '12', amount: '120' };
const order = { id: 1, jobCardNo: 90, partyName: 'Client', itemName: 'Book', orderQty: '100', pendingQty: '100', rate: '99' };

test('delivery values are never populated from printed DN prices or ERP order rates; invoices retain their source rate', () => {
  const dn = evaluateDispatchRules({ source, orders: [order] });
  assert.equal(dn.outcome, 'READY_TO_POST');
  const payload = dn.payloads[0];
  for (const field of dispatchValueFields) assert.equal(payload[field], undefined, field);
  assert.equal(payload.dispatchQty, '10');
  assert.equal(payload.effectiveQty, '10');
  assert.equal(payload.dnNo, source.voucherNumber);
  assert.equal(source.rate, '12', 'Original DN evidence stays intact');
  assert.equal(transactionMatchesPayload({ ...payload, id: 1, rate: null, jobValue: null }, payload, { strictDocument: true }), true);
  const invoice = evaluateDispatchRules({ source: { ...source, voucherTypeName: 'GST SALE', voucherNumber: 'INV1' }, orders: [order] });
  assert.equal(invoice.payloads[0].rate, '12');
  assert.equal(invoice.payloads[0].isBillable, true);
});

test('all value and tax fields are removed even from cached or billable delivery payloads', () => {
  const fields = Object.fromEntries(dispatchValueFields.map(field => [field, '999']));
  const dn = { ...fields, dispatchType: 'Delivery Note', invoiceNo: '', isBillable: true, dispatchQty: '10' };
  const cleaned = applyDispatchValuePolicy(dn);
  for (const field of dispatchValueFields) assert.ok(!Object.hasOwn(cleaned, field));
  assert.equal(cleaned.dispatchQty, '10');
  assert.equal(dn.rate, '999');
  assert.deepEqual(applyDispatchValuePolicy({ ...dn, dispatchType: 'Invoice', invoiceNo: 'INV1' }), { ...dn, dispatchType: 'Invoice', invoiceNo: 'INV1' });
});

test('both ERP create transports omit DN billing values, including stale payload fields', async t => {
  const previous = Object.fromEntries(['DISPATCH_WRITE_ENABLED', 'ERP_AUTH_SERVICE_KEY', 'ERP_DISPATCH_API_KEY', 'ERP_DISPATCH_WRITE_MODE'].map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.DISPATCH_WRITE_ENABLED = 'true'; process.env.ERP_AUTH_SERVICE_KEY = 'test'; process.env.ERP_DISPATCH_API_KEY = 'test';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => { calls.push(JSON.parse(options.body)); return Response.json({ ok: true }); });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const payload = { ...evaluateDispatchRules({ source, orders: [order] }).payloads[0], rate: '12', amount: '120', jobValue: '120', taxableValue: '120', taxAmount: '0' };
  for (const mode of ['legacy-batch', 'service']) {
    process.env.ERP_DISPATCH_WRITE_MODE = mode;
    await api.recordDispatchPayloads([payload]);
    const sent = calls.at(-1).entries?.[0] || calls.at(-1);
    for (const field of dispatchValueFields) assert.ok(!Object.hasOwn(sent, field), `${mode}: ${field}`);
    assert.equal(sent.dispatchQty, '10');
  }
});

test('blank DN value fields pass immutable-ID and legacy history verification', async t => {
  const old = process.env.ERP_AUTH_SERVICE_KEY; process.env.ERP_AUTH_SERVICE_KEY = 'test';
  t.after(() => { if (old === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = old; });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const tx = { ...evaluateDispatchRules({ source, orders: [order] }).payloads[0], id: 1, rate: null, jobValue: null };
  let legacy = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/by-id/')) return legacy ? Response.json({}, { status: 404 }) : Response.json({ ...tx, linkedDnNos: '', isBillable: false, isAdhoc: false });
    return Response.json([{ id: 1, challan_no: tx.challanNo, dispatch_date: tx.dispatchDate, job_card_no: 90, party_name: 'Client', item_name: 'Book',
      po_no: '', dispatch_qty: '10', effective_qty: '10', dispatch_type: 'Delivery Note', invoice_no: '', dn_no: tx.dnNo,
      rate: null, job_value: null, is_billable: false, is_adhoc: false, linked_dn_nos: '' }]);
  });
  assert.equal((await api.readDispatchTransactionDetails(tx)).jobValue, null);
  legacy = true;
  assert.equal((await api.readDispatchTransactionDetails(tx)).rate, null);
});

test('a DN quantity amendment never recalculates job value or copies a revised printed rate', () => {
  const tx = { id: 1, dispatchType: 'Delivery Note', invoiceNo: '', dispatchQty: '10', effectiveQty: '10', rate: null, jobValue: null };
  const row = { ...source, quantity: 11, rate: '99', sourceBeforeChange: source, sourcePresent: true,
    processingState: 'SOURCE_CHANGED_AFTER_POST', erpTransactionId: 1, sourceFingerprint: 'current' };
  const preview = buildDispatchAmendment(row, [tx]);
  assert.equal(preview.patch.dispatchQty, '11');
  assert.ok(!Object.hasOwn(preview.patch, 'rate'));
  assert.ok(!Object.hasOwn(preview.patch, 'jobValue'));
});
