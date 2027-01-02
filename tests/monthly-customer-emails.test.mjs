import test from 'node:test';
import assert from 'node:assert/strict';
import { erpCustomerEmails, addMonthlyCustomerEmails } from '../src/lib/monthly-customer-emails.mjs';
import { monthlySummaryCsv, monthlyCustomerText } from '../src/lib/dispatch-monthly-summary.mjs';

test('ERP emails combine legacy and multiple addresses, remove duplicates and verify customer identity', () => {
  const record = { name: 'Customer A', email: 'Accounts <Accounts@example.com>; billing@example.com',
    emailAddresses: ['accounts@example.com', 'dispatch@example.com, sales@example.com', '', null] };
  assert.equal(erpCustomerEmails(record, ' customer  A '), 'Accounts@example.com, billing@example.com, dispatch@example.com, sales@example.com');
  assert.throws(() => erpCustomerEmails(record, 'Customer B'), /identity/);
  assert.equal(erpCustomerEmails({ ...record, aliasNames: ['Customer B'] }, 'Customer B'), erpCustomerEmails(record, 'Customer A'));
  assert.equal(erpCustomerEmails({ name: 'DREAMLAND PUBLICATIONS', email: 'sales@example.com' }, 'DREAMLAND PUBLICATIONS, DELHI (BOARD BOOK)'), 'sales@example.com');
  assert.equal(erpCustomerEmails({ name: 'Customer A', email: null, emailAddresses: [] }, 'Customer A'), '');
});

test('enrichment reuses customer reads across companies and isolates failed, missing and unmatched lookups', async () => {
  const report = { clients: ['A', 'A', 'B', 'C', 'D', 'Wrong', ''].map(customer => ({ customer, missingCustomer: !customer })) };
  const before = structuredClone(report), calls = [];
  const enriched = await addMonthlyCustomerEmails(report, async customer => {
    calls.push(customer);
    if (customer === 'C') throw Object.assign(Error(), { status: 404 });
    if (customer === 'D') throw Error('ERP down');
    return { name: customer === 'Wrong' ? 'Someone else' : customer, email: customer === 'B' ? '' : 'a@example.com' };
  });
  assert.deepEqual(calls.sort(), ['A', 'B', 'C', 'D', 'Wrong']);
  assert.deepEqual(enriched.clients.map(client => client.emailStatus), ['found', 'found', 'missing', 'not_found', 'unavailable', 'unavailable', 'missing_customer']);
  assert.deepEqual(report, before);
  const controller = new AbortController(); controller.abort();
  const aborted = await addMonthlyCustomerEmails(report, () => assert.fail('must not lookup after deadline'), { signal: controller.signal });
  assert.equal(aborted.clients[0].emailStatus, 'unavailable');
});

test('CSV keeps multiple emails in one quoted cell and copied statements include the addresses', () => {
  const client = { company: 'Printer', customer: 'A', customerEmail: 'a@example.com, b@example.com',
    documents: [{ date: '2026-12-25', number: 'INV/1', description: 'Book', type: 'Invoice' }] };
  assert.match(monthlySummaryCsv([client]), /"Customer email"/);
  assert.match(monthlySummaryCsv([client]), /"a@example.com, b@example.com"/);
  assert.match(monthlyCustomerText(client, { from: '2026-12-01', to: '2026-12-31' }), /Customer email: a@example.com, b@example.com/);
});
