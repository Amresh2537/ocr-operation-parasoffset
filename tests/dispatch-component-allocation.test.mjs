import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { dispatchSourceIssues } from '../src/lib/dispatch-posting-status.mjs';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';
import { resolveManualDispatchTarget, manualDispatchPayloads } from '../src/lib/dispatch-manual-submit.mjs';
import { printedDispatchComponents } from '../src/lib/dispatch-component-allocation.mjs';

const source = { voucherTypeName: 'GST SALE', voucherNumber: '2797/2026-27', voucherDate: '2026-12-09',
  challanNo: '2325', jobReference: '1370', serialReference: '2668', partyName: 'KABY TOYS', itemName: 'PRINTED BOX',
  description: 'RACING SPRINT CAR\n40PKTX50 + 1PKTX35\nS.No 2668, JOB:- 1370\nWITH TRAY\n20PKTX100\nS.No 2669, JOB:- 1370',
  quantity: 2035, unit: 'Nos', rate: 23.5, amount: 47822.50 };
const orders = ['BOX', 'TRAY'].map((kind, index) => ({ id: 2036 + index, jobCardNo: 1370, jobCardId: 1471,
  itemName: `RACING SPRINT CAR CORRUGATED ${kind}`, partyName: 'KABY TOYS', orderQty: '5000', pendingQty: index ? '5000' : '3832' }));
const entries = orders.map((order, index) => ({ id: 16864 + index, jobNo: 1370, jobCardId: 1471,
  serialNumber: 2668 + index, itemName: `${order.itemName} `, partyName: 'KABY TOYS', qty: '5000' }));

test('independent packing evidence preserves each quantity and rejects unverified arithmetic', () => {
  const components = printedDispatchComponents(source);
  assert.deepEqual(components.map(item => [item.serial, item.quantity]), [['2668', 2035], ['2669', 2000]]);
  assert.equal(printedDispatchComponents({ ...source, description: 'S.No 2668 and S.No 2669 JOB 1370' }).length, 0);
  for (const packing of ['2000 perhaps', '9007199254740991PKTX100']) {
    const unverified = { ...source, description: source.description.replace('20PKTX100', packing) };
    assert.equal(printedDispatchComponents(unverified)[1].quantity, null);
    assert.equal(dispatchSourceIssues(unverified)[0].code, 'source_component_allocation');
    assert.throws(() => resolveManualDispatchTarget(unverified, entries, orders), /not verified/);
  }
  assert.equal(printedDispatchComponents({ ...source, description: source.description.replace('20PKTX100', '40PKTX50 + 1PKTX35') })[1].quantity, 2035);
});

test('a main-item quantity split cannot silently discard the independently quantified tray', () => {
  for (const overrides of [{}, { quantitySplits: [{ orderId: 2036, quantity: 2035 }] },
    { values: { serialReference: '2668', orderId: 2036 } }]) {
    const result = evaluateDispatchRules({ source, orders, jobEntries: entries, overrides });
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.ok(result.flags.some(flag => flag.code === 'source_component_allocation'));
    assert.equal(result.payloads.length, 0);
    const issues = dispatchSourceIssues({ ...source, quantityRole: 'physical_item', overrides });
    assert.ok(issues.some(issue => issue.code === 'source_component_allocation'));
    assert.match(issues[0].reason, /2668.*2035.*2669.*2000/);
  }
});

test('manual approval cannot submit only one component from a combined source description', () => {
  assert.throws(() => resolveManualDispatchTarget(source, entries, orders), /component/);
  assert.throws(() => manualDispatchPayloads(source, source, {}, { ...entries[0], orders: [orders[0]] }), /component/);
});

test('immutable component evidence survives changing only the selected main-item fields', () => {
  const edited = { ...source, sourceOriginal: { description: source.description }, description: 'RACING SPRINT CAR CORRUGATED BOX',
    overrides: { values: { serialReference: '2668' }, quantitySplits: [{ orderId: 2036, quantity: 2035 }] } };
  assert.equal(evaluateDispatchRules({ source: edited, orders, jobEntries: entries }).outcome, 'REVIEW_REQUIRED');
  assert.equal(dispatchSourceIssues(edited)[0].code, 'source_component_allocation');
});

test('manual order identity tolerates ERP title whitespace after exact JOB, item and customer checks', () => {
  const tray = { ...source, serialReference: '2669', description: 'RACING SPRINT CAR CORRUGATED TRAY', quantity: 2000,
    overrides: { values: { orderId: 2037 } } };
  assert.equal(resolveManualDispatchTarget(tray, entries, orders).orders[0].id, 2037);
  assert.throws(() => resolveManualDispatchTarget({ ...tray, overrides: { values: { orderId: 2036 } } }, entries, orders), /does not belong/);
});

test('review shows all JOB/S.No references from the Sheet evidence schema', () => {
  const summary = dispatchReviewSummary({ ...source, description: '', tallySheetEvidence: {
    references: { jobs: ['1370'], serials: ['2668', '2669'], allocationRequired: true } } });
  assert.equal(summary.source.find(field => field.label === 'S.No').value, '2668, 2669');
});
