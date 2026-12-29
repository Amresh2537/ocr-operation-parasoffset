import test from 'node:test';
import assert from 'node:assert/strict';
import { isDispatchReportMainItem } from '../src/lib/dispatch-report-item.mjs';

test('cost breakdowns do not become independent report items even when they omit JOB and serial', () => {
  const main = { itemName: 'Printed book', jobReference: '100', serialReference: '', quantity: 1000, rate: 12.5 };
  const costs = ['Printing Rate', 'Plate rate', 'CTP charges', 'Binding Charges', 'Lamination charges', 'Carton', 'Bundle', 'Packing Charges'];
  const rows = [main, ...costs.map(itemName => ({ itemName, quantity: 1000, rate: 3, jobReference: '', serialReference: '' }))];
  assert.deepEqual(rows.filter(isDispatchReportMainItem), [main]);
  assert.equal(main.quantity, 1000);
  assert.equal(main.rate, 12.5);
  assert.equal(isDispatchReportMainItem({ itemName: 'Unknown service', quantityRole: 'charge_only' }), false);
  assert.equal(isDispatchReportMainItem({ itemName: 'GST', quantityRole: 'accounting_only' }), false);
});

test('distinct products and serials stay independent, and legitimate standalone items remain', () => {
  const rows = [
    { itemName: 'Printed Box', jobReference: '100', serialReference: '1' },
    { itemName: 'Printed Tray', jobReference: '100', serialReference: '2' },
    { itemName: 'Printed Label', jobReference: '100', serialReference: '1' },
    { itemName: 'PLATE', quantityRole: 'physical_item' },
    { itemName: 'CTP', quantityRole: 'physical_item' },
    { itemName: 'PRINTING CHARGES FOR JOB WORK', quantityRole: 'main_item_candidate' },
    { itemName: 'Carton', quantityRole: 'physical_item', invoiceStandaloneGoods: true },
  ];
  assert.deepEqual(rows.filter(isDispatchReportMainItem), rows);
  assert.equal(isDispatchReportMainItem({ itemName: 'Printing rate', quantityRole: 'main_item_candidate' }), true);
  assert.equal(isDispatchReportMainItem({ itemName: 'PLATE', quantityRole: 'charge_only' }), false);
});
