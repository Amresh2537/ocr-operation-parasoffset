import test from 'node:test';
import assert from 'node:assert/strict';
import { manualDispatchPayloads } from '../src/lib/dispatch-manual-submit.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';

const provenance = { attemptId: 'manual-test', actorId: 'reviewer', at: new Date('2026-12-01T10:00:00Z'), createdBy: 'OCR manual | reviewer' };

test('manual submission preserves missing identity for ERP to decide, without inventing a match', () => {
  const [payload] = manualDispatchPayloads({ voucherTypeName: 'Delivery Challan', voucherNumber: 'DN/1',
    partyName: 'Printed buyer', description: 'Printed product', quantity: 100 }, {}, provenance);
  assert.equal(payload.jobCardNo, undefined);
  assert.equal(payload.jobCardId, undefined);
  assert.equal(payload.itemName, 'Printed product');
  assert.equal(payload.partyName, 'Printed buyer');
  assert.equal(payload.challanNo, 'DN/1');
});

test('direct DN submission retains actual quantity and keeps printed prices out of ERP delivery values', () => {
  const [payload] = manualDispatchPayloads({ voucherTypeName: 'Delivery Challan', voucherNumber: 'DN/1',
    quantity: 3100, rate: 38, amount: 117800 }, {}, provenance);
  assert.equal(payload.dispatchQty, '3100');
  assert.equal(payload.effectiveQty, '3100');
  assert.equal(payload.rate, undefined);
  assert.equal(payload.jobValue, undefined);
  assert.match(payload.remarks, /matching and business rules bypassed/);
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
