import { detailedInvoiceContext, detailedItemMapping } from './detailed-gst-mapping.mjs';
import { excelItemReferences } from './excel-dispatch-fields.mjs';

const text = value => String(value ?? '').trim();
const equal = (a, b) => text(a) === text(b);
const dates = value => {
  if (/^\d{4}-\d{2}-\d{2}/.test(text(value))) return text(value).slice(0, 10);
  const m = text(value).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/);
  if (!m) return '';
  const month = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase()) + 1;
  return month ? `${m[3].length === 2 ? '20' : ''}${m[3]}-${String(month).padStart(2,'0')}-${m[1].padStart(2,'0')}` : '';
};
export const salesPeriod = { from: '2026-09-01', to: '2026-10-31' };
export const inSalesPeriod = date => date >= salesPeriod.from && date <= salesPeriod.to;
export function sourceQuantityRole(description) {
  if (/^(?:bundle|graning\b|exposing\b|spot\s*u\.?\s*v\b|frame\b)/i.test(text(description))) return 'charge_only';
  if (/^(?:PRINTING CHARGES FOR\s*:?\s*-?\s*JOB WORK|PRINTED BOX)$/i.test(text(description))) return 'main_item_candidate';
  return null;
}

// Claims in the supplied JSON are checked against its raw cell evidence. This
// verifies internal source consistency, not an absent original workbook or ERP.
export function verifyDetailedSalesSource(input) {
  const errors = [], warnings = [], invoices = [], seen = new Set();
  const sheets = new Map((input.source_sheets || []).map(s => [`${s.file}|${s.name}`, new Map(s.rows.map(r => [r.row_number, r.cells]))]));
  const cell = (file, sheet, row, col) => sheets.get(`${file}|${sheet}`)?.get(row)?.[col]?.value ?? '';
  const check = (ok, message) => { if (!ok) errors.push(message); };
  for (const original of input.invoices || []) {
    const invoice = structuredClone(original);
    if (!inSalesPeriod(invoice.invoice_date)) { errors.push(`Out-of-period invoice: ${invoice.record_id}`); continue; }
    const file = invoice.source_file || invoice.sources?.[0]?.file;
    const origin = invoice.sources?.[0];
    const page = invoice.sources?.find(s => s.type === 'invoice_page');
    const company = Array.from({ length: 10 }, (_, n) => cell(file, origin?.sheet, n + 1, 'A')).find(value => equal(value, 'PARAS OFFSET (P) LTD'));
    check(equal(company, 'PARAS OFFSET (P) LTD'), `Company evidence differs: ${invoice.record_id}`);
    if (invoice.invoice_number) {
      const key = `${company}|${invoice.invoice_date}|${invoice.invoice_number}`;
      check(!seen.has(key), `Duplicate source invoice: ${key}`); seen.add(key);
    }
    if (page) {
      check(equal(cell(file,page.sheet,4,'G'),invoice.invoice_number), `Invoice number differs: ${invoice.record_id}`);
      check(dates(cell(file,page.sheet,4,'J'))===invoice.invoice_date, `Invoice date differs: ${invoice.record_id}`);
      check(equal(cell(file,page.sheet,21,'A'),invoice.buyer), `Buyer differs: ${invoice.record_id}`);
    } else {
      const row = origin?.row;
      check(dates(cell(file,origin?.sheet,row,'A'))===invoice.invoice_date, `Register date differs: ${invoice.record_id}`);
      check(equal(cell(file,origin?.sheet,row,'F'),invoice.invoice_number), `Register number differs: ${invoice.record_id}`);
      if (invoice.month === '2026-09') {
        check(!(invoice.items || []).length && !(invoice.job_numbers || []).length && !invoice.po_reference,
          `September copied fields must not enrich ledger: ${invoice.record_id}`);
        check(equal(cell(file,origin?.sheet,row,'G'),invoice.invoice_total), `September total differs: ${invoice.record_id}`);
        if (invoice.buyer) check((invoice.accounting_lines || []).some(line => Object.entries(line.cells || {}).some(([column, c]) => column <= 'H' && equal(c.value, invoice.buyer))), `September buyer evidence differs: ${invoice.record_id}`);
      } else if (invoice.buyer) check(equal(cell(file,origin?.sheet,row,'B'),invoice.buyer), `Register buyer differs: ${invoice.record_id}`);
    }
    for (const item of invoice.items || []) {
      const source = item.source, sheet = source?.sheet, row = source?.row;
      const itemFile = source?.file || file;
      const pageItem = Boolean(page);
      const columns = pageItem ? ['J','K','M'] : ['W','Y','Z'];
      check(equal(cell(itemFile,sheet,row,'B'),item.description), `Item label differs: ${invoice.invoice_number}/${row}`);
      for (const [index, field] of ['quantity','rate','amount'].entries())
        check(equal(cell(itemFile,sheet,row,columns[index]),item[field]), `${field} differs: ${invoice.invoice_number}/${row}`);
      if (item.quantity != null) {
        const qtyFormat = sheets.get(`${itemFile}|${sheet}`)?.get(row)?.[columns[0]]?.number_format || '';
        check(qtyFormat.toLowerCase().includes(text(item.unit).toLowerCase()) && !!item.unit, `Unit differs: ${invoice.invoice_number}/${row}`);
      }
      const role = sourceQuantityRole(item.description);
      check(role && role === item.quantity_role, `Quantity role needs review: ${invoice.invoice_number}/${row}`);
      item.quantity_role = role;
      for (const line of item.description_lines || []) {
        const m = line.source_cell?.match(/^([A-Z]+)(\d+)$/);
        check(m && equal(cell(itemFile,sheet,Number(m[2]),m[1]),line.text), `Description evidence differs: ${invoice.invoice_number}/${line.source_cell}`);
      }
      // Remove only the adjacent accounting heading previously attached to Bundle.
      const full = [item.description, ...(item.description_lines || []).map(line => line.text)].join('\n');
      check(equal(full,item.full_description), `Full description differs: ${invoice.invoice_number}/${row}`);
    }
    if (invoice.items?.length) {
      const refs = excelItemReferences({ description:[invoice.context,...invoice.items.map(item=>item.full_description)].filter(Boolean).join('\n') });
      check((invoice.serial_numbers || []).every(value=>refs.serials.includes(value)), `Serial candidates differ from printed source: ${invoice.record_id}`);
      check((invoice.lot_numbers || []).every(value=>refs.lots.includes(value)), `LOT candidates differ from printed source: ${invoice.record_id}`);
    }
    if (invoice.po_reference) check(equal(cell(file,origin?.sheet,page ? 10 : origin?.row,'G'),invoice.po_reference), `PO reference differs: ${invoice.record_id}`);
    for (const charge of invoice.charges_and_totals || []) {
      const column = page ? 'M' : 'Z';
      check(equal(cell(file,origin?.sheet,charge.source_row,column),charge.amount), `Tax/total amount differs: ${invoice.invoice_number}/${charge.source_row}`);
      if (charge.rate != null && page) check(equal(cell(file,page.sheet,charge.source_row,'K'),charge.rate), `Tax rate differs: ${invoice.invoice_number}/${charge.source_row}`);
    }
    if (page && invoice.invoice_total != null) {
      const totalRows = [...(sheets.get(`${file}|${page.sheet}`)?.values() || [])].filter(cells => equal(cells.B?.value,'Total'));
      check(totalRows.some(cells => equal(cells.M?.value,invoice.invoice_total)), `Invoice total differs: ${invoice.invoice_number}`);
    }
    for (const note of invoice.linked_delivery_challans || []) {
      const matches = (input.delivery_challans || []).filter(d => d.challan_number === note.challan_number && d.date === note.date);
      check(matches.length === 1 && JSON.stringify(matches[0]) === JSON.stringify(note), `Linked DN differs: ${invoice.invoice_number}/${note.challan_number}`);
      for (const item of note.items || []) {
        const sheet = 'Delivery Challan Register', row = item.source_row;
        check(equal(cell(file,sheet,row,'B'),item.description), `DN item differs: ${note.challan_number}/${row}`);
        const rawQuantity = cell(file,sheet,row,'H');
        const parsedQuantity = typeof rawQuantity === 'number' ? rawQuantity : Number(text(rawQuantity).replaceAll(',', '').match(/^[+-]?[\d.]+/)?.[0]);
        check(parsedQuantity === item.outward_quantity, `DN quantity differs: ${note.challan_number}/${row}`);
        const format = sheets.get(`${file}|${sheet}`)?.get(row)?.H?.number_format || '';
        check(!!item.unit && `${format} ${typeof rawQuantity === 'string' ? rawQuantity : ''}`.toLowerCase().includes(item.unit.toLowerCase()), `DN unit differs: ${note.challan_number}/${row}`);
      }
    }
    invoice.items ||= [];
    const context = detailedInvoiceContext(invoice);
    if (invoice.quantity_verification === 'matches_linked_dn' && context.quantityVerification !== 'source_dn_quantity_match')
      warnings.push({ invoice: invoice.invoice_number, reason: 'Claimed DN verification did not independently reconcile.' });
    invoices.push({ invoice, context, mappings: invoice.items.map(item => detailedItemMapping(invoice,item,context)) });
  }
  return { errors, warnings, invoices, verificationBasis: 'Raw cells embedded in supplied JSON; original workbooks and ERP were not independently fetched.' };
}
