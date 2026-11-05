// Run alongside the installed bridge files. No hosted requests or config writes.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readChangedVouchers } from './tally.mjs';
import { tallyTransport } from './tally-http.mjs';
import { withXmlExport } from './xml-export.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(process.env.TALLY_BRIDGE_DATA_DIR || path.join(directory, 'bridge-data'), 'config.json'), 'utf8'));
const decode = value => String(value || '').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim();
const field = (xml, name) => decode(xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))?.[1]);
const identity = xml => ({
  guid: field(xml, 'GUID') || decode(xml.match(/\bREMOTEID="([^"]*)"/i)?.[1]),
  masterId: field(xml, 'MASTERID'), alterId: field(xml, 'ALTERID'),
  type: field(xml, 'VOUCHERTYPENAME'), number: field(xml, 'VOUCHERNUMBER'), date: field(xml, 'DATE'),
});
const xmlEscape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const originalRequest = tallyTransport.request;
const selected = [];
const accepted = new Set(config.voucherTypes.map(value => value.trim().toLowerCase()));
const stop = new Error('Read-only diagnostic complete');

async function inspect(label, url, options) {
  console.log(`\n${label}`);
  const response = await originalRequest(url, options);
  if (!response.ok) throw new Error(`Tally HTTP ${response.status}`);
  const seen = new Set();
  let count = 0, unexpected = 0, duplicate = 0, changed = 0;
  await withXmlExport(response, options.signal, async records => {
    for await (const xml of records) {
      const row = identity(xml);
      const expected = selected.find(item => item.guid === row.guid);
      const repeated = seen.has(row.guid);
      const different = expected && ['alterId', 'number', 'type', 'date'].some(key => row[key] !== expected[key]);
      count++;
      if (!expected) unexpected++;
      if (repeated) duplicate++;
      if (different) changed++;
      seen.add(row.guid);
      if (count <= 25) {
        console.log(JSON.stringify({ ...row, expected: Boolean(expected), duplicate: repeated, changed: Boolean(different) }));
        const guids = [...xml.matchAll(/<GUID(?:\s[^>]*)?>([\s\S]*?)<\/GUID>/gi)].map(match => decode(match[1]));
        if (guids.length > 1) console.log(JSON.stringify({ allGuidsInVoucher: guids }));
      }
    }
  });
  console.log(JSON.stringify({ count, unexpected, duplicate, changed, missingGuids: selected.filter(item => !seen.has(item.guid)).map(item => item.guid) }));
}

tallyTransport.request = async (url, options) => {
  // Fail closed: this script can only contact the configured Tally endpoint.
  if (url !== config.tallyUrl) throw new Error('Non-Tally request blocked');
  if (options.body.includes('<ID>BridgeVoucherIndex</ID>')) {
    const response = await originalRequest(url, options);
    if (!response.ok) throw new Error(`Tally HTTP ${response.status}`);
    const rows = [];
    const counts = new Map();
    await withXmlExport(response, options.signal, async records => {
      for await (const xml of records) {
        const row = identity(xml);
        counts.set(row.type, (counts.get(row.type) || 0) + 1);
        if (selected.length < 20 && accepted.has(row.type.toLowerCase()) && row.guid && row.number && /^\d{8}$/.test(row.date)) {
          selected.push(row);
          rows.push(xml);
        }
      }
    });
    console.log('ACTUAL VOUCHER COUNTS BY TYPE');
    console.log(JSON.stringify(Object.fromEntries(counts)));
    console.log('FIRST REQUESTED BATCH');
    selected.forEach(row => console.log(JSON.stringify(row)));
    // Feed the unchanged first page into the installed bridge request builder.
    return new Response(`<ENVELOPE>${rows.join('')}</ENVELOPE>`);
  }
  if (options.body.includes('<ID>BridgeVouchers</ID>')) {
    console.log('INSTALLED DETAIL FILTER');
    console.log(decode(options.body.match(/<SYSTEM[^>]*>([\s\S]*?)<\/SYSTEM>/)?.[1]));
    await inspect('INSTALLED MASTER-ID FILTER RESPONSE', url, options);
    if (selected.every(row => /^[A-Za-z0-9._:-]{1,300}$/.test(row.guid))) {
      const formula = selected.map(row => `($GUID = "${row.guid}")`).join(' OR ');
      const body = options.body.replace(/(<SYSTEM[^>]*>)[\s\S]*?(<\/SYSTEM>)/, (_, start, end) => `${start}${xmlEscape(formula)}${end}`);
      await inspect('GUID FILTER COMPARISON RESPONSE', url, { ...options, body });
    } else console.log('GUID comparison skipped: identifiers need additional TDL escaping.');
    throw stop;
  }
  return originalRequest(url, options);
};

try {
  console.log('READ-ONLY TALLY DIAGNOSTIC: no uploads, no settings or watermark changes');
  await readChangedVouchers({ ...config, watermark: 0, reportOnly: true }, { onBatch: async () => { throw new Error('Upload blocked'); } });
  console.log('No eligible first detail batch was found.');
} catch (error) {
  if (error !== stop) { console.error(error.message); process.exitCode = 1; }
  else console.log(stop.message);
} finally {
  tallyTransport.request = originalRequest;
}
