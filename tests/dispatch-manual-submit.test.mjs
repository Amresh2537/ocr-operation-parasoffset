import test from 'node:test';
import assert from 'node:assert/strict';
import { manualDispatchPayloads, resolveManualDispatchTarget } from '../src/lib/dispatch-manual-submit.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';

const provenance = { attemptId: 'manual-test', actorId: 'reviewer', at: new Date('2026-12-01T10:00:00Z'), createdBy: 'OCR manual | reviewer' };

const target = { id: 18724, jobNo: 1709, serialNumber: 3228, jobCardId: 1810, partyName: 'Buyer', itemName: 'December News', orders: [] };
test('manual submission requires a freshly resolved JOB/S.No instead of creating an unmapped transaction', () => {
  assert.throws(() => manualDispatchPayloads({}, {}, provenance), /live ERP/);
  assert.throws(() => resolveManualDispatchTarget({}, []), /valid JOB/);
  assert.throws(() => resolveManualDispatchTarget({ jobReference: '1709', serialReference: '3228' }, []), /one ERP item/);
});

test('direct DN submission retains actual quantity and keeps printed prices out of ERP delivery values', () => {
  const [payload] = manualDispatchPayloads({ voucherTypeName: 'Delivery Challan', voucherNumber: 'DN/1',
    jobReference: '1709', serialReference: '3228', quantity: 3100, rate: 38, amount: 117800 }, {}, provenance, target);
  assert.equal(payload.dispatchQty, '3100');
  assert.equal(payload.effectiveQty, '3100');
  assert.equal(payload.rate, undefined);
  assert.equal(payload.jobValue, undefined);
  assert.equal(payload.jobCardId, 1810);
  assert.equal(payload.serialNumber, '3228');
  assert.equal(payload.itemName, 'December News');
  assert.equal(payload.isAdhoc, false);
  assert.match(payload.remarks, /JOB\/S.No verified/);
});

test('corrected JOB/S.No ignores stale cached proposals and validates the product and selected order', () => {
  const source = { jobReference: '1709', serialReference: '3228', voucherDate: '2026-12-04', partyName: 'Buyer', description: 'December News' };
  const resolved = resolveManualDispatchTarget(source, [target]);
  const [payload] = manualDispatchPayloads(source, { proposedPayloads: [{ jobCardId: 999, itemName: 'Wrong cached item' }] }, provenance, resolved);
  assert.equal(payload.jobCardId, 1810);
  assert.equal(payload.itemName, 'December News');
  assert.throws(() => resolveManualDispatchTarget(source, [target, target]), /one ERP item/);
  assert.equal(resolveManualDispatchTarget({ ...source, description: 'Brandict Catalog' }, [{ ...target, itemName: 'T-Shirt Belly Wrap' }]).itemName, 'T-Shirt Belly Wrap');
  assert.throws(() => resolveManualDispatchTarget({ ...source, overrides: { values: { orderId: 55 } } }, [target], []), /selected dispatch order/);
});

test('JOB 1628 product matches despite ERP list numbering and Tally packing metadata', () => {
  const entry = { id: 18397, jobNo: 1628, serialNumber: 3112, jobCardId: 1729,
    partyName: 'VEE PEE CREATIONS PVT LTD', itemName: '3. VPKO5951 , VPKO5951 , VPKO5951 , VPKO5951' };
  const source = { jobReference: '1628', serialReference: '3112', voucherDate: '2026-11-28', partyName: entry.partyName,
    itemName: 'PRINTED SHEETS', description: 'VPKO5951 , VPKO5951 , VPKO5951 , VPKO5951\n4+4 2SET CTP OLD\nSIZE:- 28X35/250 SBS + GRANING\n12BX300 + 1BX400\nS.No 3112, JOB:- 1628' };
  const resolved = resolveManualDispatchTarget(source, [entry]);
  const [payload] = manualDispatchPayloads(source, {}, provenance, resolved);
  assert.equal(payload.jobCardId, 1729);
  assert.equal(payload.itemName, entry.itemName);
  assert.equal(payload.isAdhoc, false);
  assert.equal(resolveManualDispatchTarget({ ...source, description: source.description.replaceAll('VPKO5951', 'VPKO5954') }, [entry]).itemName, entry.itemName);
  assert.equal(resolveManualDispatchTarget({ ...source, partyName: 'Another buyer' }, [entry]).partyName, entry.partyName);
});

test('ERP readback rejects a saved transaction whose internal JOB or order mapping was lost', () => {
  const payload = { challanNo: '2190', jobCardNo: 1709, jobCardId: 1810, dispatchOrderId: 12, itemName: 'December News', dispatchQty: 24584, isAdhoc: false };
  const transaction = { ...payload, id: 4286 };
  assert.equal(transactionMatchesPayload(transaction, payload, { requireItemMapping: true }), true);
  for (const change of [{ jobCardId: null }, { jobCardId: 999 }, { dispatchOrderId: null }, { isAdhoc: true }])
    assert.equal(transactionMatchesPayload({ ...transaction, ...change }, payload, { requireItemMapping: true }), false);
});

test('manual quantity verification reads the actual ERP form aggregate and rejects ambiguous balances', async t => {
  const old = process.env.ERP_AUTH_SERVICE_KEY; process.env.ERP_AUTH_SERVICE_KEY = 'test';
  t.after(() => old === undefined ? delete process.env.ERP_AUTH_SERVICE_KEY : process.env.ERP_AUTH_SERVICE_KEY = old);
  const row = { job_card_id: 1810, job_card_number: 1709, party_name: 'Buyer', item_name: 'December News', dispatched_qty: '24584', pending_qty: '16' };
  let response = [row];
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /\/api\/dispatch\/all-items\?clientName=Buyer$/);
    return Response.json(response);
  });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  assert.deepEqual(await api.readDispatchItemBalance(target), { dispatchedQty: 24584, pendingQty: '16' });
  for (response of [[row, row], [{ ...row, job_card_id: 999 }], [{ ...row, dispatched_qty: '' }], { data: [row] }])
    await assert.rejects(api.readDispatchItemBalance(target), /balance/);
});

test('historical item balance uses one exact order instead of the raw zero FMS pending aggregate', async t => {
  const old = process.env.ERP_AUTH_SERVICE_KEY; process.env.ERP_AUTH_SERVICE_KEY = 'test';
  t.after(() => old === undefined ? delete process.env.ERP_AUTH_SERVICE_KEY : process.env.ERP_AUTH_SERVICE_KEY = old);
  const historical = { id: 4405, jobCardId: null, jobNo: 2185, serialNumber: 4135, itemName: 'TAG WILD MUSK', partyName: 'KNIT INDIA APAREL PVT LTD (SHEIKH BROTHERS)' };
  const order = { id: 452, jobCardId: null, jobCardNo: 2185, partyName: historical.partyName, itemName: historical.itemName,
    orderQty: '51,000', pendingQty: '3,000', dispatchQty: '48,000' };
  let orders = [order]; const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url); paths.push(parsed.pathname);
    assert.equal(parsed.pathname, '/api/dispatch-service/orders'); assert.equal(parsed.searchParams.get('jobCardNo'), '2185');
    return Response.json({ data: orders, total: orders.length });
  });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  assert.deepEqual(await api.readDispatchItemBalance(historical), { dispatchedQty: 48000, pendingQty: 3000 });
  orders = [order, { ...order, id: 999, jobCardId: 888 }, { ...order, id: 998, itemName: 'TAG WILD MUSK BLUE' }, { ...order, id: 997, partyName: 'Another Buyer' }];
  assert.deepEqual(await api.readDispatchItemBalance(historical), { dispatchedQty: 48000, pendingQty: 3000 });
  for (orders of [[order, { ...order, id: 453 }], [{ ...order, dispatchQty: '0' }], [{ ...order, pendingQty: '' }],
    [{ ...order, orderQty: 'unknown' }], [{ ...order, serialNumber: 999 }]]) {
    await assert.rejects(api.readDispatchItemBalance(historical), error => error.code === 'ERP_BALANCE_INVALID');
  }
  assert.ok(paths.every(path => !path.endsWith('/pending')), 'Raw historical FMS zero is never used as the dispatched balance');
});

test('manual transport sends reviewed data without application payload validation and exposes ERP rejection', async t => {
  const saved = Object.fromEntries(['DISPATCH_WRITE_ENABLED', 'ERP_AUTH_SERVICE_KEY', 'ERP_DISPATCH_WRITE_MODE'].map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.DISPATCH_WRITE_ENABLED = 'true'; process.env.ERP_AUTH_SERVICE_KEY = 'test'; process.env.ERP_DISPATCH_WRITE_MODE = 'legacy-batch';
  let sent;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sent = JSON.parse(options.body);
    return Response.json({ error: 'ERP requires a job' }, { status: 422 });
  });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const entries = [{ dispatchQty: '0', challanNo: '', dispatchType: 'Delivery Note' }];
  await assert.rejects(api.recordManualDispatchPayloads(entries, { idempotencyKey: 'manual-test' }), /ERP requires a job/);
  assert.deepEqual(sent.entries, entries);
});

test('a rejected or uncertain manual submission shows approval separately from ERP completion', () => {
  for (const status of ['REJECTED', 'PENDING']) {
    const result = dispatchPostingStatus({ processingState: status === 'REJECTED' ? 'REVIEW_REQUIRED' : 'VERIFICATION_REQUIRED',
      manualSubmission: { status, error: 'ERP response needs attention' } });
    assert.match(result.title, /Manually approved/);
    assert.notEqual(result.state, 'RECORDED');
    assert.equal(result.reason, 'ERP response needs attention');
  }
});

test('an explicitly selected ERP service credential performs one PATCH without bearer fallback or replay',async t=>{
  const keys=['DISPATCH_WRITE_ENABLED','ERP_AUTH_SERVICE_KEY','ERP_DISPATCH_API_KEY'];
  const old=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  t.after(()=>{for(const [key,value] of Object.entries(old))value===undefined?delete process.env[key]:process.env[key]=value;});
  process.env.DISPATCH_WRITE_ENABLED='true';process.env.ERP_AUTH_SERVICE_KEY='test-service';process.env.ERP_DISPATCH_API_KEY='test-dispatch';
  let calls=0;
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    calls++;assert.equal(options.method,'PATCH');assert.equal(options.headers['x-service-key'],'test-service');assert.equal(options.headers.Authorization,undefined);
    return Response.json({id:3,invoiceNo:'2901/2026-27'});
  });
  const api=await applicationModule('src/lib/dispatch-erp-client.js',{},new Set());
  await api.patchDispatchTransaction(3,{invoiceNo:'2901/2026-27'},{auth:'service',idempotencyKey:'mapping-test'});
  assert.equal(calls,1);
});
