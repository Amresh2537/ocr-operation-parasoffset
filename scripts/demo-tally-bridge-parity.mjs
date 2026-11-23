// Local demonstration using a constructed source. Never contacts Tally or MongoDB.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { tallyTransport } from '../bridge/tally-http.mjs';
import { readChangedVouchers } from '../bridge/tally.mjs';
import { tallyExportForRequest } from '../tests/helpers/tally-export.mjs';
import { normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';
import { compressDispatchSources, expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';

const xml = await readFile(new URL('../fixtures/tally-export-parity.xml', import.meta.url), 'utf8');
const original = tallyTransport.request;
try {
  tallyTransport.request = async (_url, { body }) => new Response(body.includes('BridgeCompanies')
    ? '<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company-1</GUID></COMPANY></ENVELOPE>'
    : tallyExportForRequest(`<ENVELOPE>${xml}</ENVELOPE>`, body));
  const batch = await readChangedVouchers({ companyName: 'PARAS', tallyUrl: 'http://local-fixture.invalid', bridgeId: 'local-demo', voucherTypes: ['GST SALE'], watermark: 0, reportOnly: true });
  const document = normalizeTallySource(batch.documents[0]);
  const restored = expandDispatchSources(JSON.parse(JSON.stringify(compressDispatchSources(document))));
  if (JSON.stringify(document) !== JSON.stringify(restored)) throw Error('Storage round trip differed');
  const dir = 'output/tally-bridge-audit-20261120';
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/structured-demo.json`, JSON.stringify({ evidence: 'Constructed fixture; no database write or live Tally connection', bridgeVersion: batch.bridgeVersion,
    storageRoundTripVerified: true, document: restored }, null, 2));
  console.log(JSON.stringify({ bridgeVersion: batch.bridgeVersion, mappedLines: document.lines.length,
    rawInventoryEntries: document.source.inventoryEntriesRead, output: `${dir}/structured-demo.json`, storageRoundTripVerified: true }));
} finally { tallyTransport.request = original; }
