import { excelItemReferences } from './excel-dispatch-fields.mjs';

export const tallyRecoPresent = value => value != null && String(value).trim() !== '' && !/^(?:not applicable|n\/a|-)$/i.test(String(value).trim());
const clean = value => tallyRecoPresent(value) ? String(value).trim() : '';
const norm = value => clean(value).toLowerCase().replace(/\s+/g, ' ');
const unique = values => [...new Set(values.map(clean).filter(Boolean))];
const refs = value => unique(clean(value).split(/[\n,;]+/));
export const tallyRecoProtected = row => Boolean(row.attemptId || row.erpTransactionId || ['POSTING', 'POSTED', 'ALREADY_RECORDED', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST', 'SOURCE_CANCELLED', 'SOURCE_REMOVED', 'FORCE_CLOSED', 'REJECTED', 'SOURCE_OPTIONAL'].includes(row.processingState));
export function tallyRecoNumber(value) {
  const text = clean(value).replaceAll(',', '');
  if (!text) return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) throw Error(`Invalid number: ${text}`);
  return Number(text);
}
export function tallyRecoQuantity(value) {
  const match = /^(-?[\d,]+(?:\.\d+)?)\s*(.*?)$/.exec(clean(value));
  if (!match) return { quantity: null, unit: '' };
  return { quantity: tallyRecoNumber(match[1]), unit: match[2].trim() };
}
export function tallyRecoVoucher(voucher, items) {
  if (!/^202610\d{2}$/.test(voucher.Date)) throw Error('Only October 2026 source is allowed');
  const key = JSON.parse(voucher.Key);
  if (key.length !== 2 || key[0] !== voucher.CompanyGUID || key[1] !== voucher.VoucherGUID) throw Error('Voucher key mismatch');
  if (!['GST SALE', 'Delivery Challan'].includes(voucher.Type)) throw Error('Unsupported voucher type');
  const date = `${voucher.Date.slice(0, 4)}-${voucher.Date.slice(4, 6)}-${voucher.Date.slice(6)}`;
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw Error('Invalid voucher date');
  const ordered = [...items].sort((a, b) => Number(a.Line) - Number(b.Line));
  const lines = ordered.map((item, index) => {
    if (Number(item.Line) !== index + 1 || item.Key !== voucher.Key || item.VoucherNumber !== voucher.Number) throw Error('Item identity mismatch');
    const actual = tallyRecoQuantity(item.ActualQty), billed = tallyRecoQuantity(item.BilledQty);
    const parsed = excelItemReferences({ itemName: item.Item, description: item.Description });
    const jobs = unique([...refs(item.JOBReferences), ...parsed.jobs]);
    const serials = unique([...refs(item.SerialReferences), ...parsed.serials]);
    const lots = unique([...refs(item.LOTReferences), ...parsed.lots]);
    const rate = clean(item.Rate).split('/');
    const tracking = refs(item.TrackingNumbers);
    const fields = { itemName: clean(item.Item), description: clean(item.Description),
      quantity: actual.quantity ?? billed.quantity, quantityText: clean(item.ActualQty) || clean(item.BilledQty),
      unit: actual.unit || billed.unit, rate: tallyRecoNumber(rate[0]), amount: tallyRecoNumber(item.Amount),
      jobReference: jobs.length === 1 ? jobs[0] : '', serialReference: serials.length === 1 ? serials[0] : '',
      lotReference: lots.length === 1 ? lots[0] : '', poNumber: clean(voucher.PONumber),
      // DispatchDocNo is a separate transport/document reference. It is not
      // proof of a linked Delivery Challan or an ERP challan identity.
      challanNo: voucher.Type === 'Delivery Challan' ? voucher.Number : '',
      linkedDnNos: voucher.Type === 'GST SALE' ? tracking.join(', ') : '',
    };
    const charge = /^(?:bundle|graning\b|graining\b|exposing\b|spot\s*u\.?\s*v\b|frame\b|lamination charge|freight charge|transport charge)/i.test(fields.itemName);
    return { fields, sourceRow: item._row, sourceLineIndex: index, raw: item,
      evidence: { jobNumbers: jobs, explicitJobNumbers: jobs, serialNumbers: serials, lotNumbers: lots, pairs: parsed.pairs,
        allocationRequired: jobs.length > 1 || serials.length > 1 || lots.length > 1 },
      quantityRole: charge ? 'charge_only' : 'physical_item' };
  });
  const sourceTotal = tallyRecoNumber(voucher.ItemAmountSum);
  if (sourceTotal != null && lines.every(line => line.fields.amount != null) && Math.abs(sourceTotal - lines.reduce((n, line) => n + line.fields.amount, 0)) > 0.05) throw Error(`Item amounts do not reconcile: ${voucher.Number}`);
  return { voucher, lines, date, companyKey: norm(voucher.Company) };
}

// Existing nonblank facts are retained. Differences remain source evidence for review.
export function tallyRecoMerge(row, incoming, voucher) {
  const changes = [], conflicts = [], fields = {};
  for (const [field, value] of Object.entries(incoming.fields)) {
    if (!tallyRecoPresent(value)) continue;
    const previous = row[field];
    if (!tallyRecoPresent(previous)) { fields[field] = value; changes.push({ field, before: previous ?? null, after: value, kind: 'filled' }); continue; }
    if (['quantity', 'rate', 'amount'].includes(field) ? Number(previous) === Number(value) : norm(previous) === norm(value)) continue;
    if (field === 'description' && norm(value).startsWith(norm(previous))) {
      fields[field] = value; changes.push({ field, before: previous, after: value, kind: 'expanded' });
    } else if (field !== 'quantityText') conflicts.push({ field, existing: previous, incoming: value });
  }
  if (/^GSTIN\s*\/\s*UIN\s*:|^GSTIN\s*:$/i.test(clean(row.partyName)) && clean(voucher.Party)) {
    fields.partyName = clean(voucher.Party);
    changes.push({ field: 'partyName', before: row.partyName, after: fields.partyName, kind: 'corrected_header_label' });
  } else if (norm(row.partyName) !== norm(voucher.Party)) conflicts.push({ field: 'partyName', existing: row.partyName, incoming: voucher.Party });
  const context = { ...(row.invoiceContext || {}) };
  for (const [field, value] of Object.entries({ consignee: clean(voucher.Consignee), buyerGstin: clean(voucher.BuyerGSTIN), poNumber: clean(voucher.PONumber), paymentTerms: clean(voucher.PaymentTerms), dispatchDocumentNumber: clean(voucher.DispatchDocNo) })) {
    if (value && !tallyRecoPresent(context[field])) {
      context[field] = value;
      changes.push({ field: `invoiceContext.${field}`, before: row.invoiceContext?.[field] ?? null, after: value, kind: 'filled' });
    } else if (value && norm(context[field]) !== norm(value)) conflicts.push({ field: `invoiceContext.${field}`, existing: context[field], incoming: value });
  }
  if (changes.some(change => change.field.startsWith('invoiceContext.'))) fields.invoiceContext = context;
  return { fields, changes, conflicts };
}

export function tallyRecoPlan(input, documents, rows) {
  const plans = [], unmatched = [], protectedRows = [], errors = [];
  const sourceKeys = new Set();
  for (const voucher of input.vouchers) {
    if (sourceKeys.has(voucher.Key)) throw Error('Duplicate source voucher');
    sourceKeys.add(voucher.Key);
    let parsed;
    try { parsed = tallyRecoVoucher(voucher, input.items.filter(item => item.Key === voucher.Key)); }
    catch (error) { errors.push({ voucher: voucher.Number, error: error.message }); continue; }
    const matches = documents.filter(doc => doc.companyKey === parsed.companyKey && doc.voucherTypeName === voucher.Type && doc.voucherNumber === voucher.Number && doc.voucherDate === parsed.date);
    if (matches.length > 1) { errors.push({ voucher: voucher.Number, error: 'Ambiguous database voucher' }); continue; }
    const document = matches[0];
    if (!document) { unmatched.push(parsed); continue; }
    const storedRows = rows.filter(row => row.companyKey === parsed.companyKey && row.voucherGuid === document.voucherGuid && row.sourcePresent);
    if (storedRows.length !== parsed.lines.length || new Date(document.writeLock?.expiresAt || 0) > new Date()) { errors.push({ voucher: voucher.Number, error: 'Item count differs or active write lock' }); continue; }
    const mapped = [];
    for (const incoming of parsed.lines) {
      const matching = storedRows.filter(row => row.sourceLineIndex === incoming.sourceLineIndex);
      if (matching.length !== 1) { errors.push({ voucher: voucher.Number, line: incoming.sourceLineIndex, error: 'Item identity ambiguous' }); continue; }
      const row = matching[0];
      if (tallyRecoProtected(row)) { protectedRows.push({ id: String(row._id), voucher: voucher.Number, state: row.processingState }); continue; }
      const merged = tallyRecoMerge(row, incoming, voucher);
      mapped.push({ row, incoming, ...merged });
    }
    plans.push({ document, parsed, mapped });
  }
  return { plans, unmatched, protectedRows, errors };
}
