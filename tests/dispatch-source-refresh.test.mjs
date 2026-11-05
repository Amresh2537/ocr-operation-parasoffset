import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchLineSourceChanged, dispatchSourceFingerprint } from '../src/lib/dispatch-source-refresh.mjs';

const line = { lineIdentity: 'l1', itemName: 'Book', quantity: 10, poNumber: '', source: { details: { isbn: '', hsnSac: '' } } };
const document = { voucherGuid: 'v1', alterId: 100, voucherTypeName: 'GST SALE', voucherNumber: '1', date: '2026-04-01', source: { invoice: { vehicleNumber: '' } }, lines: [line] };
const prior = { sourceAlterId: 100, sourcePresent: true, sourceFingerprint: dispatchSourceFingerprint(document, line) };

test('fingerprints detect missing fields, corrections, clearing, quantity and nested header/item changes', () => {
  for (const change of [
    fresh => { fresh.lines[0].poNumber = 'PO-NEW'; },
    fresh => { fresh.lines[0].quantity = 20; },
    fresh => { fresh.lines[0].itemName = ''; },
    fresh => { fresh.lines[0].source.details.isbn = '9789353762889'; },
    fresh => { fresh.source.invoice.vehicleNumber = 'DL01LX4637'; },
    fresh => { fresh.isCancelled = true; },
  ]) {
    const fresh = structuredClone(document); change(fresh);
    assert.equal(dispatchLineSourceChanged(document, fresh, fresh.lines[0], prior), true);
  }
});

test('canonical fingerprints ignore key ordering and repeated source preserves its state', () => {
  const reversed = Object.fromEntries(Object.entries(document).reverse());
  assert.equal(dispatchSourceFingerprint(reversed, line), prior.sourceFingerprint);
  assert.equal(dispatchLineSourceChanged(document, reversed, line, prior), false);
});

test('a partially failed page cannot hide a stale item behind an already updated document', () => {
  const fresh = structuredClone(document); fresh.lines[0].quantity = 20;
  assert.equal(dispatchLineSourceChanged(fresh, fresh, fresh.lines[0], prior), true);
  const legacy = { sourceAlterId: 100, sourcePresent: true, sourceOriginal: structuredClone(line) };
  assert.equal(dispatchLineSourceChanged(fresh, fresh, fresh.lines[0], legacy), true);
});

test('newer versions and restored inventory rows invalidate their previous evaluation', () => {
  assert.equal(dispatchLineSourceChanged(document, {...document,alterId:101},line,prior),true);
  assert.equal(dispatchLineSourceChanged(document,document,line,{...prior,sourcePresent:false}),true);
});
