import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { dispatchReportMainItemExpression } from './dispatch-report-item.mjs';

const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
const text = value => String(value ?? '').trim();
// Source references only: inferred matches and reviewer overrides do not prove
// that a reference was specified on the imported document.
const jobPattern = '^(?:(?:JOB|JC)(?:\\s*CARD)?(?:\\s*NO\\.?)?[\\s:#-]*)?0*[1-9][0-9]*$';
const serialPattern = '^(?!0+$)(?!NA$|N/A$|NONE$|NULL$|NIL$|NO$)[A-Z0-9][A-Z0-9/-]*$';
const specified = (value, pattern) => new RegExp(pattern, 'i').test(text(value));
const mongoSpecified = (field, pattern) => ({ $regexMatch: {
  input: { $trim: { input: { $convert: { input: `$${field}`, to: 'string', onNull: '', onError: '' } } } },
  regex: pattern, options: 'i',
} });

export function missingReferencesInput(params) {
  const allowed = new Set(['from', 'to', 'customer', 'companyKey', 'type', 'missing', 'limit', 'cursor']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) fail(`Unknown or repeated parameter: ${key}`);
  }
  const from = params.get('from') || '', to = params.get('to') || '';
  const customer = text(params.get('customer')), companyKey = text(params.get('companyKey'));
  if (customer.length > 300 || companyKey.length > 300) fail('Customer and companyKey must be at most 300 characters.');
  if (Boolean(from) !== Boolean(to)) fail('Supply both from and to dates.');
  for (const date of [from, to].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0, 10) !== date) fail('Dates must be valid YYYY-MM-DD values.');
  }
  if (from > to) fail('from must be on or before to.');
  if (!from && !customer) fail('Supply a date range or customer name.');
  const type = params.get('type') ?? 'both', missing = params.get('missing') ?? 'either';
  if (!['both', 'invoice', 'delivery'].includes(type)) fail('type must be both, invoice or delivery.');
  if (!['either', 'both'].includes(missing)) fail('missing must be either or both.');
  const rawLimit = params.get('limit') ?? '100', cursor = params.get('cursor') ?? '';
  if (!/^[1-9]\d{0,3}$/.test(rawLimit) || Number(rawLimit) > 1000) fail('limit must be between 1 and 1000.');
  if (params.has('cursor') && !/^[a-f0-9]{24}$/i.test(cursor)) fail('Invalid cursor.');
  return { from, to, customer, companyKey, type, missing, limit: Number(rawLimit), cursor };
}

export function missingReferencesFilter(options, afterId) {
  const delivery = { $or: [{ voucherTypeName: { $regex: 'delivery|^dn$', $options: 'i' } }, { dispatchType: 'Delivery Note' }] };
  const missingJob = { $not: [mongoSpecified('jobReference', jobPattern)] };
  const missingSerial = { $not: [mongoSpecified('serialReference', serialPattern)] };
  const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    sourcePresent: { $ne: false },
    processingState: { $nin: ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL'] },
    ...(options.from ? { voucherDate: { $gte: options.from, $lte: options.to } } : {}),
    ...(options.customer ? { partyName: { $regex: `^${escapeRegex(options.customer)}$`, $options: 'i' } } : {}),
    ...(options.companyKey ? { companyKey: options.companyKey } : {}),
    ...(options.type === 'delivery' ? delivery : options.type === 'invoice' ? { $nor: [delivery] } : {}),
    ...(afterId ? { _id: { $gt: afterId } } : {}),
    $expr: { $and: [dispatchReportMainItemExpression(),
      { [options.missing === 'both' ? '$and' : '$or']: [missingJob, missingSerial] }] },
  };
}

export const missingReferencesProjection = Object.fromEntries([
  'companyKey', 'partyName', 'voucherGuid', 'voucherNumber', 'voucherDate', 'voucherTypeName', 'dispatchType',
  'invoiceNo', 'deliveryNoteNo', 'dnNo', 'itemName', 'description', 'quantity', 'rate', 'unit', 'jobReference', 'serialReference',
].map(key => [key, 1]));

function numeric(value) {
  if (value == null || text(value) === '') return null;
  const number = Number(text(value).replaceAll(',', ''));
  return Number.isFinite(number) ? number : null;
}

export function missingReferenceItem(row) {
  const identity = dispatchDocumentIdentity(row);
  return {
    id: String(row._id), company_key: row.companyKey || '', customer_name: row.partyName || '',
    document_number: identity.documentNumber,
    document_type: identity.delivery ? 'delivery_note' : 'invoice', document_date: row.voucherDate || null,
    item_description: row.description || row.itemName || '', item_quantity: numeric(row.quantity), item_rate: numeric(row.rate),
    item_unit: row.unit || '',
    job_card_number_specified: specified(row.jobReference, jobPattern) ? 'yes' : 'no',
    serial_number_specified: specified(row.serialReference, serialPattern) ? 'yes' : 'no',
  };
}
