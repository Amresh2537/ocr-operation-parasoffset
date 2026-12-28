import PDFDocument from 'pdfkit';
import { create as createFont } from 'fontkit';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dispatchItemTitle, dispatchPendingReason } from './dispatch-entry-list.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { dispatchEntryDateRange, dispatchFinancialYear } from './dispatch-financial-year.mjs';
import { dispatchExportColumns, dispatchExportValues } from './dispatch-entry-export.mjs';

export const missingJobPdfLimit = 5000;
const missingWidths = [32, 53, 108, 112, 144, 61, 104, 164];
const missingHeaders = ['#', 'Date', 'Client', 'Invoice / DN', 'Item / description', 'Quantity', 'References / suggestion', 'Status / pending reason'];
const number = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
let fontAssets;
async function loadFont() {
  fontAssets ||= readFile(join(process.cwd(), 'assets/fonts/NotoSansDevanagari.ttf'))
    .then(data => ({ data, coverage: createFont(data) })).catch(error => { fontAssets = null; throw error; });
  return fontAssets;
}

export function missingJobPdfSummary(rows) {
  const quantities = new Map();
  let invalidQuantities = 0;
  for (const row of rows) {
    const effective = effectiveDispatchSource(row), value = number(effective.quantity);
    if (!Number.isFinite(value) || value <= 0) { invalidQuantities++; continue; }
    const unit = String(effective.unit || 'Unit not supplied');
    quantities.set(unit, (quantities.get(unit) || 0) + value);
  }
  return {
    entries: rows.length,
    documents: new Set(rows.map(row => JSON.stringify([row.companyKey, row.voucherGuid || row.voucherNumber, row.voucherTypeName]))).size,
    clients: new Set(rows.map(row => row.partyName).filter(Boolean)).size,
    suggestions: rows.filter(row => number(row.suggestedMatch?.jobCardNo) > 0).length,
    quantities: [...quantities].sort(([a], [b]) => a.localeCompare(b)), invalidQuantities,
  };
}

function filterLines(params) {
  const parties = params.getAll('party'), range = dispatchEntryDateRange(params), year = dispatchFinancialYear(params);
  const clients = !parties.length ? 'All clients' : parties.length <= 3 && parties.join(', ').length <= 150
    ? parties.join(', ') : `${parties.length} selected clients`;
  return [
    ...(year ? [`Financial year: ${year.value} (${year.from} to ${year.to})`] : []),
    `Clients: ${clients}${params.get('client') ? ` | Client search: ${params.get('client')}` : ''}`,
    `Document dates: ${range.$gte} to ${range.$lte || 'latest available'} | Status: ${(params.get('state') || 'ALL').replaceAll('_', ' ')}${params.get('showSuccessful') === '0' ? ' / not completed' : params.get('showSuccessful') === '1' ? ' / completed' : ''}${params.get('missingJob') === '1' ? ' / missing JC only' : ''} | Order: ${params.get('direction') === 'asc' ? 'oldest first' : 'newest first'}`,
    [params.get('search') ? `Document/item search: ${params.get('search')}` : '', params.get('job') ? `Job search: ${params.get('job')}` : '',
      params.get('hold') && params.get('hold') !== 'ALL' ? `Attention: ${params.get('hold').replaceAll('_', ' ')}` : ''].filter(Boolean).join(' | '),
  ].filter(Boolean);
}

export async function createMissingJobPdf(rows, params, { generatedAt = new Date(), signal, entryRows } = {}) {
  const entryExport = Array.isArray(entryRows);
  const widths = entryExport ? [88, 58, 76, 48, 58, 88, 120, 54, 64, 64, 60] : missingWidths;
  const headers = entryExport ? dispatchExportColumns : missingHeaders;
  const year = dispatchFinancialYear(params);
  const title = entryExport ? `Dispatch entries summary${year ? ` / FY ${year.value}` : ''}` : 'Missing JOB / JC summary';
  const { data, coverage } = await loadFont();
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', autoFirstPage: false, bufferPages: true,
    margins: { top: 30, left: 32, right: 32, bottom: 40 }, font: data,
    info: { Title: title, Author: 'Paras Offset', CreationDate: generatedAt } });
  const chunks = [];
  const complete = new Promise((resolve, reject) => { doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  // A synchronous layout failure may destroy the stream before we await it.
  complete.catch(() => {});
  const summary = missingJobPdfSummary(rows), left = 32, width = widths.reduce((a, b) => a + b, 0), lineHeight = 12, fontSize = 8.2;
  const safe = value => [...String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')]
    .map(char => /[\n\r\t]/.test(char) || coverage.hasGlyphForCodePoint(char.codePointAt(0)) ? char : `[U+${char.codePointAt(0).toString(16).toUpperCase()}]`).join('');
  const write = (value, x, y, opts = {}) => doc.text(safe(value), x, y, { lineBreak: false, ...opts });
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const wrap = (value, available) => {
    const lines = [];
    for (const paragraph of safe(value).split(/\r?\n/)) {
      let current = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        if (current && doc.widthOfString(`${current} ${word}`) <= available) { current += ` ${word}`; continue; }
        if (current) { lines.push(current); current = ''; }
        if (doc.widthOfString(word) <= available) { current = word; continue; }
        for (const { segment } of segmenter.segment(word)) {
          if (current && doc.widthOfString(current + segment) > available) { lines.push(current); current = ''; }
          current += segment;
        }
      }
      lines.push(current);
    }
    return lines.length ? lines : [''];
  };
  const generated = generatedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  let y, tableTop;
  const tableHeader = () => {
    doc.fontSize(8.4);
    const labels = headers.map((header, index) => wrap(header, widths[index] - 10));
    const height = Math.max(26, Math.max(...labels.map(lines => lines.length)) * lineHeight + 10);
    doc.rect(left, y, width, height).fill('#244c54');
    doc.fillColor('#ffffff');
    let x = left;
    for (let index = 0; index < labels.length; index++) {
      labels[index].forEach((line, lineIndex) => write(line, x + 5, y + 5 + lineIndex * lineHeight));
      x += widths[index];
    }
    y += height; tableTop = y;
    doc.fontSize(fontSize).fillColor('#243c46');
  };
  const newPage = first => {
    doc.addPage();
    doc.fillColor('#216672').fontSize(9); write('PARAS OFFSET / DISPATCH', left, 24);
    doc.fontSize(first ? 20 : 13).fillColor('#203c45'); write(title, left, first ? 42 : 41);
    doc.fontSize(8).fillColor('#637780'); write(`Generated: ${generated} IST`, 530, 25);
    y = first ? 81 : 65;
    if (first) {
      doc.fontSize(8.3); write(entryExport ? 'All matching pages included. Doc qty repeats per item; Qty and Value are item-level. Blank values are unavailable.'
        : 'All matching pages included. ERP suggestions are unconfirmed; this document does not post or change entries.', left, y); y += 24;
      doc.roundedRect(left, y, width, 51, 5).fill('#eef6f7');
      const metrics = [['ENTRIES', summary.entries], ['DOCUMENTS', summary.documents], ['CLIENTS', summary.clients], ['WITH ERP SUGGESTIONS', summary.suggestions]];
      if (entryExport) metrics.pop();
      metrics.forEach(([label, count], index) => {
        doc.fontSize(7.8).fillColor('#5d747c'); write(label, left + 13 + index * width / metrics.length, y + 8);
        doc.fontSize(17).fillColor('#203c45'); write(count.toLocaleString('en-IN'), left + 13 + index * width / metrics.length, y + 23);
      });
      y += 65; doc.fontSize(8.2).fillColor('#4d626c');
      const quantities = summary.quantities.slice(0, 7).map(([unit, quantity]) => `${quantity.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}`).join(' | ');
      for (const line of [...filterLines(params), `Source quantities (invoice/DN quantities may overlap): ${quantities || 'Not supplied'}${summary.quantities.length > 7 ? ' | More units appear in the item list.' : ''}${summary.invalidQuantities ? ` | ${summary.invalidQuantities} entries need quantity review.` : ''}`]) {
        for (const part of wrap(line, width)) { write(part, left, y); y += 12; }
      }
      y += 12;
    }
    tableHeader();
  };
  try {
    signal?.throwIfAborted(); newPage(true);
    if (!rows.length) { doc.fontSize(10).fillColor('#4d626c'); write(entryExport ? 'No entries match the selected filters.' : 'No entries match the selected Missing JOB / JC filters.', left + 8, y + 18); }
    for (let index = 0; index < rows.length; index++) {
      if (index % 25 === 0) { await new Promise(resolve => setImmediate(resolve)); signal?.throwIfAborted(); }
      const row = rows[index], effective = effectiveDispatchSource(row);
      const quantity = number(effective.quantity);
      const cells = entryExport ? entryRows[index] : [String(index + 1), row.voucherDate || 'Not supplied', row.partyName || 'Not supplied',
        `${row.voucherTypeName || 'Document'}\n${row.voucherNumber || 'Not supplied'}`,
        dispatchItemTitle(effective), `${Number.isFinite(quantity) ? quantity.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : effective.quantityText || 'Not supplied'}\n${effective.unit || 'Unit not supplied'}`,
        `Challan: ${effective.challanNo || 'Not supplied'}\nS.No: ${effective.serialReference || 'Not supplied'}\nSuggested JC: ${row.suggestedMatch?.jobCardNo || 'Not available'}`,
        `${String(row.processingState || 'UNPROCESSED').replaceAll('_', ' ')}\n${dispatchPendingReason(row)}`];
      doc.fontSize(fontSize);
      const wrapped = cells.map((value, column) => wrap(value, widths[column] - 10));
      const totalLines = Math.max(...wrapped.map(lines => lines.length));
      let offset = 0;
      while (offset < totalLines) {
        let available = Math.floor((doc.page.height - 40 - y - 10) / lineHeight);
        const fullPage = Math.floor((doc.page.height - 40 - tableTop - 10) / lineHeight);
        if (available < 1 || offset === 0 && totalLines <= fullPage && totalLines > available) { newPage(false); available = Math.floor((doc.page.height - 40 - y - 10) / lineHeight); }
        const count = Math.min(totalLines - offset, available), height = count * lineHeight + 10;
        doc.rect(left, y, width, height).fill(index % 2 ? '#f5f8f9' : '#ffffff');
        doc.fillColor('#243c46').fontSize(fontSize);
        let x = left;
        for (let column = 0; column < wrapped.length; column++) {
          const lines = entryExport && column === 2 && offset > 0 && offset >= wrapped[column].length ? wrap(`${row.voucherNumber || ''} (continued)`, widths[column] - 10)
            : !entryExport && column === 0 && offset > 0 ? [String(index + 1), 'cont.'] : wrapped[column].slice(offset, offset + count);
          lines.slice(0, count).forEach((line, lineIndex) => write(line, x + 5, y + 5 + lineIndex * lineHeight));
          x += widths[column];
        }
        y += height; doc.moveTo(left, y).lineTo(left + width, y).strokeColor('#dbe5e7').lineWidth(.5).stroke();
        offset += count;
        if (offset < totalLines) newPage(false);
      }
    }
    const range = doc.bufferedPageRange();
    for (let page = range.start; page < range.start + range.count; page++) {
      doc.switchToPage(page); doc.page.margins.bottom = 0;
      doc.moveTo(left, doc.page.height - 29).lineTo(left + width, doc.page.height - 29).strokeColor('#cddde2').stroke();
      doc.fillColor('#637780').fontSize(7.3);
      write(entryExport ? 'Source snapshot / Doc qty repeats per item / invoice and DN quantities may overlap'
        : 'Queue snapshot / suggestions require review / no ERP writes', left, doc.page.height - 23);
      write(`Page ${page + 1} of ${range.count}`, left + width - 100, doc.page.height - 23);
    }
    doc.end(); return await complete;
  } catch (error) { doc.destroy(error); throw error; }
}

export function createDispatchEntriesPdf(rows, params, options) {
  return createMissingJobPdf(rows, params, { ...options, entryRows: rows.map(dispatchExportValues) });
}
