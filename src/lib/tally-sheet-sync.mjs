import { createHash } from 'node:crypto';
import { excelItemReferences } from './excel-dispatch-fields.mjs';
import { dispatchReferences, effectiveDispatchSource } from '../../bridge/dispatch-references.mjs';
import { reviewedBlankChallan } from './dispatch-recheck-evidence.mjs';
import { isDispatchServiceCharge } from './dispatch-charge-kind.mjs';

export const SHEET_TABLES = {
  Vouchers: ['Key','Company','CompanyGUID','VoucherGUID','MasterID','ALTERID','Type','Number','Date','Party','Reference','Narration','Optional','Cancelled','Buyer','BuyerAddress','BuyerGSTIN','Consignee','ConsigneeAddress','ConsigneeGSTIN','PlaceOfSupply','PONumber','PODate','PaymentTerms','DeliveryTerms','DispatchDocNo','DeliveryNoteDate','Vehicle','DispatchThrough','Destination','LRNumber','LRDate','EWayBill','IRN','AckNumber','AckDate','PartyAmount','ItemAmountSum','Warnings','RawXML','SHA256','FetchedAt'],
  Items: ['Key','VoucherNumber','Line','Item','Description','ActualQty','BilledQty','Rate','RateUnit','Discount','Amount','HSN_SAC','GSTRates','JOBReferences','SerialReferences','LOTReferences','ISBN','OrderNumbers','TrackingNumbers','RawXML'],
  Ledgers: ['Key','VoucherNumber','Line','Ledger','Amount','TaxRate','IsPartyLedger','RawXML'],
  Batches: ['Key','VoucherNumber','ItemLine','Allocation','Godown','Batch','ActualQty','BilledQty','Amount','OrderNo','TrackingNumber','RawXML'],
  Orders: ['Key','VoucherNumber','ItemLine','Allocation','OrderNo','OrderDate','DueDate','ActualQty','BilledQty','Amount','RawXML'],
  _SyncState: ['Key','SHA256','ALTERID','RawXML','CompletedAt'],
};
export const text = value => String(value ?? '').trim();
export const norm = value => text(value).replace(/_x000D_/gi, '').replace(/\s+/g, ' ').toLowerCase();
export const present = value => value != null && text(value) !== '' && !/^(?:not applicable|n\/a|-)$/i.test(text(value));
const unique = values => [...new Set(values.filter(present).map(text))];
export const sourceId = (spreadsheetId, key) => createHash('sha256').update(JSON.stringify([spreadsheetId, key])).digest('hex');
const fail = message => { throw Error(message); };
export function tableRecords(name, header, rows) {
  const expected = SHEET_TABLES[name];
  if (!expected || JSON.stringify(header.slice(0, expected.length)) !== JSON.stringify(expected)
    || header.slice(expected.length).some(present)) fail(`Unexpected ${name} headers`);
  return rows.filter(row => row.values.some(present)).map(row => ({ _row: row._row,
    ...Object.fromEntries(expected.map((key, index) => [key, text(row.values[index])])) }));
}
export function readSheetState(records) {
  const map = new Map();
  for (const record of records) {
    let key; try { key = JSON.parse(record.Key); } catch { fail('Invalid Sheet voucher key'); }
    if (!Array.isArray(key) || key.length !== 2 || key.some(value => typeof value !== 'string' || !value)) fail('Invalid Sheet company/voucher identity');
    if (map.has(record.Key)) fail('Duplicate completed Sheet voucher key');
    if (!/^[a-f0-9]{64}$/.test(record.SHA256) || !/^\d+$/.test(record.ALTERID)
      || !Number.isSafeInteger(Number(record.ALTERID)) || !Number.isFinite(Date.parse(record.CompletedAt))) fail('Invalid Sheet completion state');
    map.set(record.Key, record);
  }
  return map;
}
export function changedSheetKeys(states, saved = new Map()) {
  return [...states].filter(([key, state]) => {
    const prior = saved.get(key);
    if (prior && Number(prior.alterId) > Number(state.ALTERID)) fail('Sheet ALTERID moved backwards; restore reconciliation required');
    return !prior || prior.sha256 !== state.SHA256 || Number(prior.alterId) !== Number(state.ALTERID);
  }).map(([key]) => key);
}
export function sheetNumber(value) {
  if (!present(value)) return null;
  const clean = text(value).replaceAll(',', '');
  if (!/^-?\d+(?:\.\d+)?$/.test(clean) || !Number.isFinite(Number(clean))) fail(`Invalid numeric Sheet value: ${text(value).slice(0, 30)}`);
  return Number(clean);
}
const quantity = value => {
  if (!present(value)) return { value: null, unit: '' };
  const match = /^(-?[\d,]+(?:\.\d+)?)\s*(.*?)$/.exec(text(value));
  if (!match) fail('Unsupported Sheet quantity representation');
  return { value: sheetNumber(match[1]), unit: match[2] };
};
const refs = value => text(value).split(/[\n,;]+/).filter(present);
const date = value => {
  if (!/^\d{8}$/.test(value)) fail('Invalid Sheet voucher date');
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`;
  if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso) fail('Invalid Sheet calendar date');
  return iso;
};

export function sheetBundle(key, tables, state) {
  const matching = Object.fromEntries(Object.entries(tables).filter(([name]) => name !== '_SyncState')
    .map(([name, rows]) => [name, rows.filter(row => row.Key === key)]));
  // Some exporters leave rows from earlier exports behind. Local XML filenames
  // are content-addressed: use the completed hash to select one whole version,
  // never mix a newer header with older quantities or cancellation details.
  const localHash = value => /^local:\s*data\/xml\/([a-f0-9]{64})\.xml$/.exec(text(value))?.[1];
  let excludedSourceRows = 0;
  if (localHash(state.RawXML) === state.SHA256) {
    for (const [name, rows] of Object.entries(matching)) {
      for (const row of rows) {
        const hash = localHash(row.RawXML);
        if (!hash) fail(`Unverifiable ${name} source version`);
        if (name === 'Vouchers' && (hash !== row.SHA256 || !/^\d+$/.test(row.ALTERID)
          || Number(row.ALTERID) > Number(state.ALTERID))) fail('Sheet header/state identity or version mismatch');
      }
      matching[name] = rows.filter(row => localHash(row.RawXML) === state.SHA256);
      excludedSourceRows += rows.length - matching[name].length;
    }
  }
  const vouchers = matching.Vouchers || [];
  if (vouchers.length !== 1) fail('A completed Sheet voucher must have exactly one header');
  const voucher = vouchers[0], identity = JSON.parse(key);
  if (voucher.CompanyGUID !== identity[0] || voucher.VoucherGUID !== identity[1]
    || voucher.SHA256 !== state.SHA256 || voucher.ALTERID !== state.ALTERID) fail('Sheet header/state identity or version mismatch');
  if (!['GST SALE', 'Delivery Challan'].includes(voucher.Type) || !voucher.Number || !voucher.Company) fail('Unsupported Sheet voucher identity');
  for (const [name, rows] of Object.entries(matching)) if (name !== 'Vouchers' && rows.some(row => row.VoucherNumber !== voucher.Number)) fail('Sheet child voucher number mismatch');
  const items = [...matching.Items].sort((a, b) => Number(a.Line) - Number(b.Line));
  const headerRefs = dispatchReferences(`${voucher.DeliveryTerms}\n${voucher.Narration}`);
  const lines = items.map((item, index) => {
    if (Number(item.Line) !== index + 1) fail('Missing or duplicate Sheet item line');
    const actual = quantity(item.ActualQty), billed = quantity(item.BilledQty);
    const parsed = excelItemReferences({ itemName: item.Item, description: item.Description });
    const jobs = unique([...refs(item.JOBReferences), ...parsed.jobs]);
    const serials = unique([...refs(item.SerialReferences), ...parsed.serials]);
    const lots = unique([...refs(item.LOTReferences), ...parsed.lots]);
    const references = dispatchReferences(item.Description);
    const allocations = Object.fromEntries(['Batches', 'Orders'].map(name => [name, matching[name].filter(row => Number(row.ItemLine) === index + 1)]));
    const knownService = isDispatchServiceCharge({ itemName: item.Item })
      && (items.some(other => !isDispatchServiceCharge({ itemName: other.Item })) || /charges?|exposing/i.test(item.Item));
    const role = knownService ? 'charge_only' : !item.Item || actual.value == null ? 'accounting_only' : 'physical_item';
    return { index, sourceRow: item._row, raw: item, allocations,
      fields: { itemName: item.Item, description: item.Description, quantity: actual.value, quantityText: item.ActualQty,
        billedQuantity: billed.value, billedQuantityText: item.BilledQty, unit: actual.unit || billed.unit,
        rate: sheetNumber(text(item.Rate).split('/')[0]), amount: sheetNumber(item.Amount),
        jobReference: jobs.length === 1 ? jobs[0] : '', serialReference: serials.length === 1 ? serials[0] : '',
        lotReference: lots.length === 1 ? lots[0] : '', poNumber: present(voucher.PONumber) ? voucher.PONumber : '',
        dispatchDocumentNumber: present(voucher.DispatchDocNo) ? voucher.DispatchDocNo : '',
        challanNo: present(voucher.DispatchDocNo) ? voucher.DispatchDocNo : references.challanNo || headerRefs.challanNo || '',
        linkedDnNos: references.linkedDnNos || headerRefs.linkedDnNos || '' },
      references: { jobs, serials, lots, allocationRequired: jobs.length > 1 || serials.length > 1 || lots.length > 1 }, quantityRole: role };
  });
  for (const name of ['Batches', 'Orders']) {
    const seen = new Set();
    for (const row of matching[name]) {
      const identity = `${row.ItemLine}|${row.Allocation}`;
      if (!Number.isInteger(Number(row.ItemLine)) || Number(row.ItemLine) < 1 || Number(row.ItemLine) > lines.length
        || !/^[1-9]\d*$/.test(row.Allocation) || seen.has(identity)) fail(`Invalid ${name} allocation identity`);
      seen.add(identity);
    }
  }
  const ledgerIds = matching.Ledgers.map(row => row.Line);
  if (ledgerIds.some(value => !/^[1-9]\d*$/.test(value)) || new Set(ledgerIds).size !== ledgerIds.length) fail('Invalid ledger line identity');
  const total = sheetNumber(voucher.ItemAmountSum);
  if (total != null && lines.every(line => line.fields.amount != null)
    && Math.abs(total - lines.reduce((sum, line) => sum + line.fields.amount, 0)) > 0.05) fail('Sheet inventory amounts do not reconcile');
  return { key, state, voucher, tables: matching, lines, excludedSourceRows, companyKey: norm(voucher.Company), voucherDate: date(voucher.Date),
    isCancelled: /^yes$/i.test(voucher.Cancelled), isOptional: /^yes$/i.test(voucher.Optional) };
}

const aliases = doc => [doc.voucherGuid, doc.tallySheetVoucherGuid, doc.tallyJsonVoucherGuid,
  doc.tallyRecoEvidence?.tallyVoucherGuid, doc.tallyJsonEvidence?.tallyVoucherGuid];
const fiscalYear = value => { const d = text(value); return Number(d.slice(0, 4)) - (Number(d.slice(5, 7)) < 4 ? 1 : 0); };
export function resolveSheetDocument(bundle, documents) {
  const scoped = documents.filter(doc => doc.companyKey === bundle.companyKey);
  const matches = scoped.filter(doc => aliases(doc).includes(bundle.voucher.VoucherGUID)
    || (doc.voucherTypeName === bundle.voucher.Type && doc.voucherNumber === bundle.voucher.Number
      && fiscalYear(doc.voucherDate || doc.date) === fiscalYear(bundle.voucherDate)));
  if (matches.length > 1) return { status: 'IDENTITY_REVIEW', documents: matches, reason: 'Multiple existing vouchers share the source identity; no duplicate will be inserted' };
  const document = matches[0];
  if (document && ((document.tallySheetVoucherGuid && document.tallySheetVoucherGuid !== bundle.voucher.VoucherGUID)
    || aliases(document).some(value => value?.startsWith(`${bundle.voucher.CompanyGUID}-`) && value !== bundle.voucher.VoucherGUID)))
    return { status: 'IDENTITY_REVIEW', document, reason: 'A different real Tally GUID is already associated with this voucher; replacement requires reconciliation' };
  if (document && (document.voucherNumber !== bundle.voucher.Number || document.voucherTypeName !== bundle.voucher.Type
    || (document.voucherDate || document.date) !== bundle.voucherDate)) return { status: 'IDENTITY_REVIEW', document, reason: 'Existing voucher number, type or date differs; reconcile identity before changing history' };
  return { status: document ? 'MATCHED' : 'NEW', document };
}
export const protectedSheetRow = row => Boolean(row.attemptId || row.erpTransactionId
  || ['POSTING','POSTED','ALREADY_RECORDED','VERIFICATION_REQUIRED','SOURCE_CHANGED_AFTER_POST','FORCE_CLOSED', 'REJECTED','SOURCE_REMOVED'].includes(row.processingState));
const sameValue = (field, old, incoming) => present(old) && present(incoming) && ['quantity','billedQuantity','rate','amount'].includes(field)
  ? Number(text(old).split('/')[0].replaceAll(',', '')) === Number(incoming) : norm(old) === norm(incoming);

export function planSheetVoucher(bundle, documents, rows) {
  const identity = resolveSheetDocument(bundle, documents);
  if (identity.status === 'IDENTITY_REVIEW') return { ...identity, lines: [] };
  const document = identity.document;
  if (document && new Date(document.writeLock?.expiresAt || 0) > new Date()) return { status: 'BUSY', document, lines: [] };
  if (document?.tallySheet && Number(document.tallySheet.alterId) > Number(bundle.state.ALTERID)) fail('Older Sheet version cannot replace the accepted source');
  const stored = document ? rows.filter(row => row.voucherGuid === document.voucherGuid && row.companyKey === bundle.companyKey && row.sourcePresent !== false) : [];
  if (document && stored.length !== bundle.lines.length) return { status: 'ITEM_REVIEW', document, lines: [], reason: 'Item count changed; preserve existing item identities and posting history for review' };
  const mapped = [];
  for (const incoming of bundle.lines) {
    const matches = stored.filter(row => row.tallySheetLine === incoming.index + 1 || row.sourceLineIndex === incoming.index);
    if (matches.length > 1) return { status: 'ITEM_REVIEW', document, lines: [], reason: 'Ambiguous existing item position' };
    const row = matches[0];
    if (document && (!row || (present(row.itemName) && norm(row.itemName) !== norm(incoming.fields.itemName))))
      return { status: 'ITEM_REVIEW', document, lines: [], reason: 'Item order/name changed; no positional remapping was guessed' };
    const siblings = stored.filter(candidate => norm(candidate.itemName) === norm(incoming.fields.itemName));
    if (row && siblings.length > 1) {
      const references = siblings.filter(candidate => {
        const current = effectiveDispatchSource(candidate);
        return (present(incoming.fields.serialReference) || present(incoming.fields.jobReference))
          && (!present(incoming.fields.jobReference) || norm(current.jobReference) === norm(incoming.fields.jobReference))
          && (!present(incoming.fields.serialReference) || norm(current.serialReference) === norm(incoming.fields.serialReference));
      });
      const strongIdentity = references.length === 1 && String(references[0]._id) === String(row._id);
      const changedIdentity = ['description','quantity','jobReference','serialReference'].some(field => !sameValue(field, row[field], incoming.fields[field])
        && !(field === 'description' && norm(incoming.fields.description).startsWith(norm(row.description))));
      if ((references.length === 1 && !strongIdentity) || (!strongIdentity && changedIdentity))
        return { status: 'ITEM_REVIEW', document, lines: [], reason: 'Repeated item lines changed without unique matching JOB/S.No evidence; manual allocation required' };
    }
    const set = {}, changes = [], conflicts = [];
    const protectedRow = row && protectedSheetRow(row);
    const sourceAmendment = Boolean(row && document?.tallySheet && row.tallySheetSourceFields
      && ['POSTED', 'ALREADY_RECORDED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState)
      && row.amendment?.status !== 'VERIFICATION_REQUIRED');
    for (const [field, value] of Object.entries(incoming.fields)) {
      if (!row) { set[field] = value; continue; }
      if (sameValue(field, row[field], value) || (!present(row[field]) && !present(value))) continue;
      if (reviewedBlankChallan(row, { field, existing: row[field], incoming: value })) continue;
      const correctedReference = field === 'jobReference' ? row.overrides?.values?.jobCardNo
        : field === 'serialReference' ? row.overrides?.values?.serialReference : null;
      if (protectedRow && present(value) && present(correctedReference) && row.overrides?.by?.userId
        && row.overrides.note?.trim() && sameValue(field, correctedReference, value)) continue;
      if (sourceAmendment && Object.hasOwn(row.tallySheetSourceFields, field)
        && sameValue(field, row[field], row.tallySheetSourceFields[field])) {
        set[field] = value;
        changes.push({ field, before: row[field] ?? null, after: value, kind: 'source_changed_after_post' });
        continue;
      }
      if (!present(row[field]) && present(value)) {
        if (!protectedRow) { set[field] = value; changes.push({ field, before: row[field] ?? null, after: value, kind: 'filled' }); }
      } else if (field === 'quantityText' || field === 'billedQuantityText') continue;
      else if (!protectedRow && field === 'description' && norm(value).startsWith(norm(row[field]))) {
        set[field] = value; changes.push({ field, before: row[field], after: value, kind: 'expanded' });
      } else if (!protectedRow && document?.tallySheet && row.tallySheetSourceFields
        && Object.hasOwn(row.tallySheetSourceFields, field) && sameValue(field, row[field], row.tallySheetSourceFields[field])) {
        set[field] = value; changes.push({ field, before: row[field], after: value, kind: 'source_changed' });
      } else if (present(value) || document?.tallySheet) conflicts.push({ field, existing: row[field] ?? null, incoming: value, protected: Boolean(protectedRow) });
    }
    mapped.push({ incoming, row, set, changes, conflicts, protected: Boolean(protectedRow), sourceAmendment });
  }
  return { ...identity, lines: mapped };
}
