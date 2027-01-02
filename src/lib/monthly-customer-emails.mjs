import { approvedDispatchPartyLookupName } from './dispatch-party-name.mjs';

const nameKey = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function erpCustomerEmails(record, customer) {
  const names = [record?.name, record?.canonicalClientName, ...(Array.isArray(record?.aliasNames) ? record.aliasNames : [])];
  const expected = [customer, approvedDispatchPartyLookupName(customer)].filter(Boolean).map(nameKey);
  if (!names.some(name => typeof name === 'string' && expected.includes(nameKey(name)))) {
    throw Error('ERP customer identity was not confirmed.');
  }
  const emails = new Map();
  const add = value => {
    if (Array.isArray(value)) return value.forEach(add);
    if (typeof value !== 'string') return;
    // ERP may store several addresses in its legacy email field as well.
    for (const match of value.matchAll(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/gi)) {
      if (!emails.has(match[0].toLowerCase())) emails.set(match[0].toLowerCase(), match[0]);
    }
  };
  add(record.email);
  add(record.emailAddresses);
  return [...emails.values()].join(', ');
}

export async function addMonthlyCustomerEmails(report, lookup, { signal } = {}) {
  const customers = [...new Set(report.clients.filter(client => !client.missingCustomer).map(client => client.customer))];
  const results = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, customers.length) }, async () => {
    while (next < customers.length) {
      const customer = customers[next++];
      try {
        signal?.throwIfAborted();
        const customerEmail = erpCustomerEmails(await lookup(customer, { signal }), customer);
        results.set(customer, { customerEmail, emailStatus: customerEmail ? 'found' : 'missing' });
      } catch (error) {
        results.set(customer, { customerEmail: '', emailStatus: error.status === 404 ? 'not_found' : 'unavailable' });
      }
    }
  }));
  return { ...report, clients: report.clients.map(client => ({ ...client,
    ...(results.get(client.customer) || { customerEmail: '', emailStatus: 'missing_customer' }),
  })) };
}
