import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyInvoiceValues, monthlySummaryDocumentFilter } from '../src/lib/monthly-invoice-value.mjs';
import { buildMonthlySummary, monthlySummaryCsv, monthlyCustomerText } from '../src/lib/dispatch-monthly-summary.mjs';

const range = { from: '2026-12-01', to: '2026-12-31' };
const base = { companyKey: 'A', company: 'Printer', partyName: 'Customer', voucherGuid: 'invoice', voucherDate: '2026-12-25',
  voucherNumber: 'INV/1', voucherTypeName: 'GST SALE', itemName: 'Book' };

test('invoice total comes from printed GST-inclusive header fields or Tally party ledger, never item subtotal', () => {
  assert.deepEqual(monthlyInvoiceValues({ invoiceContext: { invoiceTotal: '1,180.00' }, amount: '1000' }), ['1180.00']);
  assert.deepEqual(monthlyInvoiceValues({ source: { invoiceTotal: 1180 } }), ['1180.00']);
  assert.deepEqual(monthlyInvoiceValues({ source: { invoice: { invoiceTotal: '1180.50' } } }), ['1180.50']);
  assert.deepEqual(monthlyInvoiceValues({ source: { invoice: { partyAmounts: ['-1180.25', '0.25'] } } }), ['1180.00']);
  assert.deepEqual(monthlyInvoiceValues({ source: { invoice: { partyAmounts: ['-1180', 'bad'] } } }), []);
  assert.deepEqual(monthlyInvoiceValues({ source: { invoiceTotal: '' }, amount: 1000, taxableSubtotal: 1000 }), []);
  assert.deepEqual(monthlyInvoiceValues({ invoiceContext: { invoiceTotal: 0 } }), ['0.00']);
  assert.deepEqual(monthlyInvoiceValues({ invoiceTotal: '9007199254740993.12' }), ['9007199254740993.12']);
});

test('header matching respects company and voucher and does not multiply totals by item rows', () => {
  const rows = [base, { ...base, itemName: 'Second book' }, { ...base, itemName: 'Plate rate' },
    { ...base, companyKey: 'B' }, { ...base, voucherGuid: 'dn', voucherTypeName: 'Delivery Note', invoiceTotal: 1180 }];
  const headers = [{ companyKey: 'A', voucherGuid: 'invoice', source: { invoiceTotal: 1180 } },
    { companyKey: 'B', voucherGuid: 'invoice', source: { invoiceTotal: 2360 } }];
  const before = structuredClone(rows);
  const report = buildMonthlySummary(rows, range, headers);
  const a = report.clients.find(client => client.companyKey === 'A');
  assert.equal(a.documents.find(doc => doc.type === 'Invoice').totalInclusiveGst, '1180.00');
  assert.equal(a.documents.find(doc => doc.type === 'Delivery note').totalInclusiveGst, null);
  assert.equal(report.clients.find(client => client.companyKey === 'B').documents[0].totalInclusiveGst, '2360.00');
  assert.deepEqual(rows, before);
  assert.deepEqual(monthlySummaryDocumentFilter(rows), { $or: [
    { companyKey: 'A', voucherGuid: { $in: ['invoice', 'dn'] } }, { companyKey: 'B', voucherGuid: { $in: ['invoice'] } },
  ] });
  assert.equal(monthlySummaryDocumentFilter([{ ...base, voucherGuid: '' }]), null);
  const csv = monthlySummaryCsv([a]);
  assert.match(csv, /"INV\/1","1180.00"/);
  assert.match(monthlyCustomerText(a, report), /Total incl. GST \(INR\): 1180.00/);
  assert.doesNotMatch(csv, /Customer email/);
});

test('missing and inconsistent totals remain unavailable instead of displaying a taxable amount or arbitrary value', () => {
  const missing = buildMonthlySummary([{ ...base, amount: 1000 }], range).clients[0].documents[0];
  assert.equal(missing.totalInclusiveGst, null);
  const conflict = buildMonthlySummary([{ ...base, invoiceTotal: 1180 }, { ...base, invoiceTotal: 1200 }], range).clients[0];
  assert.equal(conflict.documents[0].totalInclusiveGst, null);
  assert.match(monthlyCustomerText(conflict, range), /Not available/);
});
