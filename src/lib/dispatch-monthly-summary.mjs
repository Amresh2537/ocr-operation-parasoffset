import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { isDispatchReportMainItem } from './dispatch-report-item.mjs';
import { monthlyInvoiceValues, monthlyDocumentKey, monthlyInvoiceValueLabel } from './monthly-invoice-value.mjs';

const text = value => String(value ?? '').trim();
const fail = message => { throw Object.assign(Error(message), { status: 400 }); };
export const monthlySummaryLimit = 50000;

export function summaryMonthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0, 4)) < 1900) fail('Select a valid month.');
  const [year, number] = month.split('-').map(Number);
  return { from: `${month}-01`, to: `${month}-${new Date(Date.UTC(year, number, 0)).getUTCDate()}` };
}

export function previousSummaryMonth(now = new Date()) {
  const india = new Date(now.getTime() + 330 * 60000);
  return new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

export function summaryMonthChoices(now = new Date()) {
  const india = new Date(now.getTime() + 330 * 60000);
  return Array.from({ length: 60 }, (_, index) => {
    const date = new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth() - index, 1));
    return { value: date.toISOString().slice(0, 7), label: date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  });
}

export function monthlySummaryInput(params, now) {
  for (const key of params.keys()) if (!['month', 'from', 'to'].includes(key) || params.getAll(key).length !== 1) fail('Invalid or repeated report filter.');
  const month = params.get('month') || previousSummaryMonth(now);
  const range = summaryMonthRange(month);
  const from = params.get('from') ?? range.from, to = params.get('to') ?? range.to;
  if (params.has('from') !== params.has('to')) fail('Supply both From and To dates.');
  for (const date of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail('Enter valid From and To dates.');
  if (from > to) fail('From date must be on or before To date.');
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 366) fail('Choose a report period of up to one year.');
  return { from, to };
}

export function monthlySummaryFilter({ from, to }) {
  return { voucherDate: { $gte: from, $lte: to }, sourcePresent: { $ne: false },
    processingState: { $nin: ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL'] } };
}

export const monthlySummaryProjection = Object.fromEntries(['companyKey', 'company', 'voucherGuid', 'voucherNumber', 'voucherDate',
  'voucherTypeName', 'dispatchType', 'invoiceNo', 'deliveryNoteNo', 'dnNo', 'partyName', 'itemName', 'description',
  'quantityRole', 'invoiceStandaloneGoods', 'sourcePresent', 'processingState', 'invoiceContext.invoiceTotal',
  'invoiceTotal', 'source.invoiceTotal', 'source.invoice.invoiceTotal', 'source.invoice.partyAmounts'].map(key => [key, 1]));

export function buildMonthlySummary(rows, range, headers = []) {
  const headerValues = new Map(headers.map(header => [monthlyDocumentKey(header), monthlyInvoiceValues(header)]));
  const customers = new Map();
  for (const row of rows) {
    if (row.sourcePresent === false || ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL'].includes(row.processingState)
      || row.voucherDate < range.from || row.voucherDate > range.to) continue;
    const identity = dispatchDocumentIdentity(row);
    const customer = text(row.partyName), companyKey = text(row.companyKey);
    const customerId = JSON.stringify([companyKey, customer]);
    if (!customers.has(customerId)) customers.set(customerId, { id: customerId, customer: customer || 'Customer name missing',
      company: text(row.company) || companyKey, companyKey, missingCustomer: !customer, documents: new Map() });
    const owner = customers.get(customerId);
    const documentId = JSON.stringify([identity.delivery, row.voucherGuid || (identity.documentNumber
      ? [row.voucherDate, identity.documentNumber] : String(row._id))]);
    if (!owner.documents.has(documentId)) owner.documents.set(documentId, { id: documentId, number: identity.documentNumber || 'Number not supplied',
      date: row.voucherDate, type: identity.delivery ? 'Delivery note' : 'Invoice', descriptions: new Set(), fallback: new Set(), totals: new Set() });
    const document = owner.documents.get(documentId);
    if (!identity.delivery) for (const value of [...(headerValues.get(monthlyDocumentKey(row)) || []), ...monthlyInvoiceValues(row)]) document.totals.add(value);
    const description = text(row.description || row.itemName).replace(/_x000D_/gi, '\n');
    if (description) (isDispatchReportMainItem(row) ? document.descriptions : document.fallback).add(description);
  }
  const clients = [...customers.values()].map(client => {
    const documents = [...client.documents.values()].map(({ descriptions, fallback, totals, ...document }) => ({ ...document,
      totalInclusiveGst: document.type === 'Invoice' && totals.size === 1 ? [...totals][0] : null,
      description: [...(descriptions.size ? descriptions : fallback)].join('; ') || 'Description not supplied',
    })).sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type) || a.number.localeCompare(b.number, 'en', { numeric: true }) || a.id.localeCompare(b.id));
    return { ...client, documents, invoiceCount: documents.filter(document => document.type === 'Invoice').length,
      deliveryCount: documents.filter(document => document.type === 'Delivery note').length };
  }).sort((a, b) => a.customer.localeCompare(b.customer) || a.company.localeCompare(b.company));
  return { ...range, clients, customerCount: clients.length, documentCount: clients.reduce((sum, client) => sum + client.documents.length, 0),
    invoiceCount: clients.reduce((sum, client) => sum + client.invoiceCount, 0), deliveryCount: clients.reduce((sum, client) => sum + client.deliveryCount, 0) };
}

export function monthlyCustomerMessage(client, report) {
  return `Dear ${client.customer},\n\nPlease find the summary of invoices and delivery challans issued to you from ${report.from} to ${report.to}. Please check these deliveries and dispatches against your records and let us know if any invoice or challan is missing, or if you find any discrepancy. This will help us complete our monthly reconciliation.\n\nThank you,\n${client.company || 'Paras Offset'}`;
}

export function monthlyCustomerText(client, report) {
  return `Monthly invoice and delivery summary\nPeriod: ${report.from} to ${report.to}\n\n${monthlyCustomerMessage(client, report)}\n\n` +
    client.documents.map((document, index) => `${index + 1}. ${document.date} | ${document.type} | ${document.number} | Total incl. GST (INR): ${monthlyInvoiceValueLabel(document)}\n${document.description}`).join('\n\n');
}

export function monthlySummaryCsv(clients) {
  const rows = [['Company', 'Customer', 'S.No.', 'Document date', 'Document number', 'Total incl. GST (INR)', 'Document description', 'Document type']];
  for (const client of clients) client.documents.forEach((document, index) => rows.push([client.company, client.customer, index + 1, document.date, document.number, document.totalInclusiveGst, document.description, document.type]));
  const cell = value => { const raw = String(value ?? ''); return `"${(/^[\s\uFEFF]*[=+@-]/.test(raw) || /^[\t\r\n]/.test(raw) ? "'" + raw : raw).replaceAll('"', '""')}"`; };
  return '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
