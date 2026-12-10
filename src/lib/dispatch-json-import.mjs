import { excelItemReferences } from './excel-dispatch-fields.mjs';
import { dispatchReferences } from '../../bridge/dispatch-references.mjs';

export const sourceText = value => value == null ? '' : String(value).trim();
export const sourceNormal = value => sourceText(value).replace(/_x000D_/gi, '').toLowerCase().replace(/\s+/g, ' ');
export const sourcePresent = value => value != null && sourceText(value) !== '' && !/^(?:not applicable|n\/a|-)$/i.test(sourceText(value));
export const protectedJsonRow = row => Boolean(row.attemptId || row.erpTransactionId || ['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'SOURCE_REMOVED', 'FORCE_CLOSED', 'REJECTED'].includes(row.processingState));
const unique = values => [...new Set(values.filter(sourcePresent).map(sourceText))];
const charge = name => /^(?:bundle|graning\b|graining\b|exposing\b|spot\s*u\.?\s*v\b|frame cha)/i.test(name);
function references(values, label) {
  if (!Array.isArray(values) || values.some(value => !['string', 'number'].includes(typeof value))) throw Error(`${label} must be an array of references`);
  return unique(values.flatMap(value => sourceText(value).split(/[\n,;]+/)));
}

export function normalizeDispatchJson(input) {
  if (input.schemaVersion !== 1 || !Array.isArray(input.vouchers) || !input.companyGuid || !input.companyName) throw Error('Expected dispatch schemaVersion 1, company identity and vouchers');
  const companyKey = sourceNormal(input.companyName), guids = new Set(), identities = new Set(), lineIds = new Set();
  const vouchers = input.vouchers.map(v => {
    if (!v.voucherGuid || !v.voucherGuid.startsWith(`${input.companyGuid}-`) || guids.has(v.voucherGuid)) throw Error('Missing, duplicate or mismatched voucher GUID');
    guids.add(v.voucherGuid);
    if (!['GST SALE', 'Delivery Challan'].includes(v.voucherTypeName) || !sourceText(v.voucherNumber)) throw Error('Voucher type/number is missing or unsupported');
    if (v.invoiceNo && (v.voucherTypeName !== 'GST SALE' || sourceText(v.invoiceNo) !== sourceText(v.voucherNumber))) throw Error('Invoice number differs from its source voucher identity');
    const businessDeliveryNo = v.voucherTypeName === 'Delivery Challan' && sourceText(v.challanNo) === sourceText(v.voucherNumber);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.voucherDate) || !Number.isFinite(Date.parse(v.voucherDate)) || new Date(v.voucherDate).toISOString().slice(0, 10) !== v.voucherDate) throw Error(`Invalid voucher date: ${v.voucherNumber}`);
    if (!Number.isSafeInteger(v.alterId) || v.alterId < 0 || typeof v.isCancelled !== 'boolean' || typeof v.isOptional !== 'boolean' || !Array.isArray(v.lines)) throw Error(`Invalid voucher metadata: ${v.voucherNumber}`);
    const identity = JSON.stringify([v.voucherTypeName, v.voucherNumber, v.voucherDate]);
    if (identities.has(identity)) throw Error('Duplicate voucher identity'); identities.add(identity);
    if (v.sourceFields?.VoucherGUID && v.sourceFields.VoucherGUID !== v.voucherGuid) throw Error('Embedded voucher source identity differs');
    const headerRefs = dispatchReferences([v.sourceFields?.DeliveryTerms, v.sourceFields?.Narration].filter(Boolean).join('\n'));
    const linked = references(v.linkedDnNos, 'linkedDnNos');
    const lines = v.lines.map((line, index) => {
      if (!line.lineId || lineIds.has(line.lineId)) throw Error(`Missing/duplicate item ID: ${v.voucherNumber}`); lineIds.add(line.lineId);
      if (line.sourceFields?.Line && Number(line.sourceFields.Line) !== index + 1) throw Error(`Item order differs from source: ${v.voucherNumber}`);
      for (const field of ['quantity', 'rate', 'amount']) if (line[field] != null && (typeof line[field] !== 'number' || !Number.isFinite(line[field]) || line[field] < 0)) throw Error(`Invalid numeric ${field}: ${v.voucherNumber}/${line.lineId}`);
      const parsed = excelItemReferences(line);
      const jobs = unique([...references(line.jobReferences, 'jobReferences'), ...parsed.jobs]);
      const serials = unique([...references(line.serialReferences, 'serialReferences'), ...parsed.serials]);
      const lots = unique([...references(line.lotReferences, 'lotReferences'), ...parsed.lots]);
      const itemRefs = dispatchReferences(`${line.itemName || ''}\n${line.description || ''}`);
      const fields = { itemName: sourceText(line.itemName), description: sourceText(line.description), quantity: line.quantity ?? null,
        quantityText: line.quantity == null ? '' : `${line.quantity} ${line.unit || ''}`.trim(), unit: sourceText(line.unit), rate: line.rate ?? null, amount: line.amount ?? null,
        poNumber: sourceText(v.poNumber), invoiceNo: v.voucherTypeName === 'GST SALE' ? sourceText(v.invoiceNo || v.voucherNumber) : '',
        deliveryNoteNo: v.voucherTypeName === 'Delivery Challan' ? sourceText(v.voucherNumber) : '',
        challanNo: !businessDeliveryNo ? sourceText(v.challanNo) : '',
        linkedDnNos: linked.length ? linked.join(', ') : itemRefs.linkedDnNos || headerRefs.linkedDnNos,
        jobReference: jobs.length === 1 ? jobs[0] : '', serialReference: serials.length === 1 ? serials[0] : '', lotReference: lots.length === 1 ? lots[0] : '' };
      const evidence = { jobNumbers: jobs, explicitJobNumbers: jobs, serialNumbers: serials, lotNumbers: lots, pairs: parsed.pairs,
        allocationRequired: jobs.length > 1 || serials.length > 1 || lots.length > 1 };
      const quantityRole = !fields.itemName || !(Number(fields.quantity) > 0) ? 'accounting_only' : line.quantityRole === 'charge_only' || charge(fields.itemName) ? 'charge_only' : 'physical_item';
      return { lineId: line.lineId, index, fields, evidence, quantityRole, raw: line };
    });
    const control = v.sourceFields?.ItemAmountSum;
    if (control != null && sourceText(control) && lines.every(l => l.fields.amount != null)
      && Math.abs(Number(control) - lines.reduce((sum, l) => sum + l.fields.amount, 0)) > 0.05) throw Error(`Item amounts do not reconcile: ${v.voucherNumber}`);
    return { ...v, companyKey, normalizedLines: lines };
  });
  return { companyKey, companyGuid: input.companyGuid, companyName: input.companyName, exportedAt: input.exportedAt, vouchers };
}

export function mergeDispatchJson(row, incoming, voucher) {
  const set = {}, changes = [], conflicts = [];
  for (const [field, value] of Object.entries(incoming.fields)) {
    if (!sourcePresent(value)) continue;
    const previous = row[field];
    // Existing canonical voucherNumber already stores this exact business
    // identity. Do not rewrite thousands of rows just to duplicate its alias.
    if (['invoiceNo', 'deliveryNoteNo'].includes(field) && !sourcePresent(previous) && sourceText(value) === sourceText(row.voucherNumber)) continue;
    if (!sourcePresent(previous)) { set[field] = value; changes.push({ field, before: previous ?? null, after: value, kind: 'filled' }); continue; }
    const same = ['quantity', 'rate', 'amount'].includes(field)
      ? Number(sourceText(previous).split('/')[0].replaceAll(',', '')) === Number(value) : sourceNormal(previous) === sourceNormal(value);
    if (same) continue;
    if (field === 'description' && sourceNormal(value).startsWith(sourceNormal(previous))) { set[field] = value; changes.push({ field, before: previous, after: value, kind: 'expanded' }); }
    else if (field !== 'quantityText') conflicts.push({ field, existing: previous, incoming: value });
  }
  if (sourceText(voucher.partyName) && (!sourcePresent(row.partyName) || /^GSTIN\s*\/\s*UIN\s*:/i.test(row.partyName))) {
    set.partyName = voucher.partyName; changes.push({ field: 'partyName', before: row.partyName ?? null, after: voucher.partyName, kind: sourcePresent(row.partyName) ? 'corrected' : 'filled' });
  } else if (sourceNormal(row.partyName) !== sourceNormal(voucher.partyName) && sourcePresent(voucher.partyName)) conflicts.push({ field: 'partyName', existing: row.partyName, incoming: voucher.partyName });
  const context = { ...(row.invoiceContext || {}) }, raw = voucher.sourceFields || {};
  for (const [field, value] of Object.entries({ consignee: raw.Consignee, buyerGstin: raw.BuyerGSTIN, poNumber: voucher.poNumber, paymentTerms: raw.PaymentTerms, dispatchDocumentNumber: voucher.dispatchDocumentNumber })) {
    if (!sourcePresent(value)) continue;
    if (!sourcePresent(context[field])) { context[field] = value; changes.push({ field: `invoiceContext.${field}`, before: null, after: value, kind: 'filled' }); }
    else if (sourceNormal(context[field]) !== sourceNormal(value)) conflicts.push({ field: `invoiceContext.${field}`, existing: context[field], incoming: value });
  }
  if (changes.some(c => c.field.startsWith('invoiceContext.'))) set.invoiceContext = context;
  // A legacy summary becomes an item only when this export supplies a complete,
  // nonconflicting product/quantity pair. Keep established physical/charge roles.
  if (row.quantityRole === 'accounting_only' && incoming.quantityRole !== 'accounting_only'
    && sourcePresent(incoming.fields.itemName) && Number(incoming.fields.quantity) > 0
    && !conflicts.some(c => ['itemName', 'quantity'].includes(c.field))) {
    set.quantityRole = incoming.quantityRole;
    changes.push({ field: 'quantityRole', before: row.quantityRole, after: incoming.quantityRole, kind: 'classified' });
  }
  return { set, changes, conflicts };
}
