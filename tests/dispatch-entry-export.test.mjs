import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchExportColumns, dispatchExportValues, dispatchEntriesCsv, documentQuantity, documentQuantityPipeline, withDocumentQuantities } from '../src/lib/dispatch-entry-export.mjs';
import { createDispatchEntriesPdf } from '../src/lib/dispatch-missing-job-pdf.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const row = index => ({ _id: `line-${index}`, companyKey: 'sample', voucherGuid: `document-${index}`, voucherNumber: `DN-${index}-END`,
  voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-24', partyName: 'Example Publisher', itemName: `History Reader ${index}`,
  description: 'Printed, packed books', quantity: 10, unit: 'Nos', amount: 250, jobReference: '1254', serialReference: '2483',
  exportDocumentQuantities: [{ _id: 'Nos', total: 100, invalid: 0, versionConflict: 0 }] });

test('exports use the eleven columns, full descriptions, saved corrections and actual zero values', () => {
  assert.deepEqual(dispatchExportColumns, ['Client name', 'Doc date', 'Doc number', 'Doc qty', 'Doc type', 'Item name', 'Description', 'Qty', 'Value', 'Job card number', 'Serial number']);
  const entry = { ...row(1), description: 'First line\nLast line', overrides: { values: { quantity: 0, amount: 0 } } };
  assert.deepEqual(dispatchExportValues(entry), ['Example Publisher', '2026-12-24', 'DN-1-END', '100 Nos', 'Delivery Challan', 'History Reader 1', 'First line\nLast line', '0 Nos', '0', '1254', '2483']);
  assert.equal(dispatchExportValues({ ...row(2), amount: undefined, rate: 25 })[8], '', 'Do not invent a value from rate times quantity');
  const csv = dispatchEntriesCsv([entry, { ...row(2), partyName: '=HYPERLINK("unsafe")', description: '+formula' }]);
  assert.ok(csv.startsWith('\uFEFF"Client name","Doc date","Doc number","Doc qty","Doc type","Item name","Description","Qty","Value","Job card number","Serial number"\r\n'));
  assert.ok(csv.includes('"First line\nLast line","0 Nos","0"'));
  assert.ok(csv.includes('"\'=HYPERLINK(""unsafe"")"'));
  assert.ok(csv.includes('"\'+formula"'));
});


test('job and serial columns keep missing values blank and use saved corrections without ERP suggestions', () => {
  const missing = { ...row(1), jobReference: undefined, serialReference: undefined,
    suggestedMatch: { jobCardNo: '9999', serialReference: '8888' } };
  assert.deepEqual(dispatchExportValues(missing).slice(-2), ['', '']);
  assert.deepEqual(dispatchExportValues({ ...missing, jobReference: '1254' }).slice(-2), ['1254', '']);
  assert.deepEqual(dispatchExportValues({ ...missing, serialReference: '2483' }).slice(-2), ['', '2483']);
  assert.deepEqual(dispatchExportValues({ ...missing, serialReference: '-' }).slice(-2), ['', '']);
  const corrected = { ...row(1), overrides: { values: { jobCardNo: '01255', serialReference: '02489' } } };
  assert.deepEqual(dispatchExportValues(corrected).slice(-2), ['01255', '02489']);
  const csv = dispatchEntriesCsv([missing, corrected]);
  assert.ok(csv.includes(',"250","",""\r\n'));
  assert.ok(csv.includes(',"250","01255","02489"\r\n'));
});

test('Doc qty comes from the whole document, separates units and leaves unavailable or conflicting totals blank', () => {
  const entry = { ...row(1), exportDocumentQuantities: [{ _id: 'Nos', total: 100 }, { _id: 'Kg', total: 2.5 }] };
  assert.equal(documentQuantity(entry), '2.5 Kg + 100 Nos');
  assert.equal(documentQuantity({ ...entry, voucherGuid: '' }), '');
  assert.equal(documentQuantity({ ...entry, sourcePresent: false }), '');
  assert.equal(documentQuantity({ ...entry, exportDocumentQuantities: [{ _id: 'Nos', total: 10, invalid: 1 }] }), '');
  assert.equal(documentQuantity({ ...entry, exportDocumentQuantities: [{ _id: 'Nos', total: 10, versionConflict: 1 }] }), '');
  const identities = [{ companyKey: 'company', voucherGuid: 'guid' }], pipeline = documentQuantityPipeline(identities);
  assert.deepEqual(pipeline[0].$match.$or, identities);
  assert.deepEqual(pipeline[0].$match.quantityRole.$nin, ['charge_only', 'accounting_only']);
  const match = JSON.stringify(pipeline[0]);
  assert.ok(match.includes('companyKey') && match.includes('voucherGuid'));
  assert.ok(!match.includes('processingState') && !match.includes('itemName'), 'Totals include entered siblings and items outside the current row search');
  assert.equal(pipeline[1].$project.qty.$convert.to, 'decimal');
  assert.throws(() => documentQuantityPipeline([]), /identities are required/);
});

test('quantity batches read each exact document once, preserve version checks and leave unknown totals blank', async () => {
  const rows = [...Array.from({ length: 503 }, (_, index) => row(index)), { ...row(1), sourceAlterId: 'new' },
    { ...row(1), companyKey: 'other-company' }, { ...row(1), voucherGuid: '' }, { ...row(2), sourcePresent: false }];
  const batches = [];
  const enriched = await withDocumentQuantities(rows, async pipeline => {
    const identities = pipeline[0].$match.$or; batches.push(identities);
    return identities.filter(identity => identity.companyKey === 'sample').map(identity => ({ _id: { ...identity, unit: 'Nos' }, total: 100, invalid: 0, versions: [null] }));
  });
  assert.deepEqual(batches.map(batch => batch.length), [500, 4]);
  assert.equal(batches.flat().filter(identity => identity.voucherGuid === 'document-1').length, 2, 'Same GUID in two companies is two documents');
  assert.equal(documentQuantity(enriched[1]), '100 Nos');
  assert.equal(documentQuantity(enriched[503]), '', 'A changed source version must not inherit old totals');
  assert.equal(documentQuantity(enriched[504]), '', 'Totals never cross company boundaries');
  assert.equal(documentQuantity(enriched[505]), ''); assert.equal(documentQuantity(enriched[506]), '');
  let reads = 0; await withDocumentQuantities([], async () => { reads++; }); assert.equal(reads, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(withDocumentQuantities([row(1)], async () => { reads++; }, { signal: controller.signal }));
  assert.equal(reads, 0);
  await assert.rejects(withDocumentQuantities([row(1)], async () => { throw Error('Totals unavailable'); }), /Totals unavailable/);
});

test('eleven-column PDF prints every page and complete long descriptions with repeated headers and page numbers', async () => {
  const rows = Array.from({ length: 58 }, (_, index) => row(index));
  rows[1].description = 'Full description for offline review. '.repeat(150) + 'DESCRIPTION-END-SENTINEL';
  rows[2].partyName = 'हिंदी प्रकाशन'; rows[2].description = 'हिंदी पुस्तक';
  const bytes = await createDispatchEntriesPdf(rows, new URLSearchParams('from=2026-12-01&to=2026-12-25&showSuccessful=0'));
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  try {
    assert.ok(pdf.numPages > 1);
    const texts = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const content = await (await pdf.getPage(pageNumber)).getTextContent();
      const pageText = content.items.map(item => item.str).join(' ').replace(/\s+/g, ' '); texts.push(pageText);
      for (const header of dispatchExportColumns) assert.ok(pageText.includes(header), `Missing column ${header}`);
      assert.ok(pageText.includes(`Page ${pageNumber} of ${pdf.numPages}`));
      for (const item of content.items) if (item.str.trim()) {
        assert.ok(item.transform[4] >= 30 && item.transform[4] + item.width < 820, 'Text stays within page margins');
        assert.ok(item.transform[5] > 8, 'Text stays above the footer');
      }
    }
    const text = texts.join(' ');
    for (const entry of rows) assert.ok(text.includes(entry.voucherNumber), `Missing document ${entry.voucherNumber}`);
    assert.ok(text.replace(/\s+/g, '').includes('DESCRIPTION-END-SENTINEL'));
    assert.ok(text.includes('1254') && text.includes('2483'));
    assert.match(text, /[\u0900-\u097f]/);
    assert.doesNotMatch(text, /Status \/ pending reason|References \/ suggestion/);
  } finally { await pdf.destroy(); }
});

async function route(rows, { allowed = true, renderFailure = false, readFailure, authFailure } = {}) {
  const reads = [], renders = [];
  const app = await applicationModule('src/app/api/dispatch/export/route.js', {
    canAccessDispatch: async () => { if (authFailure) throw authFailure; return allowed; },
    scheduleMongoRead: async work => work(),
    database: async () => ({ collection: name => { assert.equal(name, 'dispatch_lines'); return { aggregate: (pipeline, options) => {
      reads.push({ pipeline, options }); return { toArray: async () => {
        if (readFailure) throw readFailure;
        if (!pipeline.at(-1).$group) return rows;
        return pipeline[0].$match.$or.map(identity => ({ _id: { ...identity, unit: 'Nos' }, total: 100, invalid: 0, versions: [null] }));
      } };
    } }; } }),
    createDispatchEntriesPdf: async (entries, params) => { if (renderFailure) throw Error('PDF generation failed'); renders.push({ entries, params }); return Buffer.from('%PDF-summary'); },
  }, new Set(['src/lib/mode.js', 'src/lib/mongodb.js', 'src/lib/mongo-work.mjs', 'src/lib/dispatch-missing-job-pdf.mjs']));
  return { ...app, reads, renders };
}
const request = (filters, format = 'pdf', signal) => new Request('http://local/api/dispatch/export', { method: 'POST', signal,
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filters, format }) });

test('PDF endpoint exports all matching pages and preserves Entries filters without adding missing-JC scope', async () => {
  const app = await route(Array.from({ length: 62 }, (_, index) => row(index)));
  const response = await app.POST(request('page=2&showSuccessful=0&party=Buyer+A&party=Buyer+B&from=2026-12-01&to=2026-12-25&search=History'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.match(response.headers.get('Content-Disposition'), /attachment; filename="dispatch-entries-.*\.pdf"/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(app.renders[0].entries.length, 62);
  assert.equal(app.renders[0].params.has('missingJob'), false);
  assert.equal(app.renders[0].params.get('page'), '1');
  assert.equal(app.renders[0].params.get('showSuccessful'), '0');
  assert.deepEqual(app.renders[0].params.getAll('party'), ['Buyer A', 'Buyer B']);
  assert.ok(app.reads[0].pipeline.some(stage => stage.$limit === 5001));
  assert.ok(app.reads[0].pipeline.some(stage => stage.$skip === 0));
  assert.equal(app.reads.length, 2);
  assert.deepEqual(app.reads[1].options.collation, { locale: 'simple' }, 'Totals use the existing binary company/GUID index');
  assert.equal(app.reads[1].pipeline[0].$match.$or.length, 62);
  const projection = app.reads[0].pipeline.find(stage => stage.$lookup).$lookup.pipeline[0].$project;
  assert.equal(projection.jobReference, 1);
  assert.equal(projection.serialReference, 1);
  assert.equal(app.reads[0].options.maxTimeMS, 8000);
  assert.equal(app.reads[1].options.maxTimeMS, 8000);
});

test('CSV exports all rows with the same eleven columns and explicit missing-JC/completed filters stay intact', async () => {
  const app = await route(Array.from({ length: 62 }, (_, index) => row(index)));
  const response = await app.POST(request('page=9&missingJob=1&showSuccessful=1&state=COMPLETED', 'csv'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/csv; charset=utf-8');
  assert.match(response.headers.get('Content-Disposition'), /\.csv"/);
  const csv = await response.text();
  assert.equal(csv.split('\r\n').length, 64);
  assert.ok(csv.includes('DN-61-END'));
  assert.ok(csv.includes('"100 Nos"'));
  assert.ok(JSON.stringify(app.reads[0].pipeline[0]).includes('$expr'));
  assert.ok(app.reads[0].pipeline.some(stage => stage.$limit === 50001));
  assert.equal(app.renders.length, 0);
});

test('2025–26 exports retain historical date scope and identify the year in PDF/CSV filenames', async () => {
  for (const format of ['pdf', 'csv']) {
    const app = await route([{ ...row(1), voucherDate: '2025-12-24' }]);
    const response = await app.POST(request('fy=2025-26&showSuccessful=0&state=PENDING', format));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Disposition'), /dispatch-entries-FY-2025-26-/);
    assert.deepEqual(app.reads[0].pipeline[0].$match.$and.find(part => part.voucherDate).voucherDate, { $gte: '2025-04-01', $lte: '2026-03-31' });
    if (format === 'csv') assert.match(await response.text(), /2025-12-24/);
  }
  const invalid = await route([]);
  assert.equal((await invalid.POST(request('fy=invalid'))).status, 400);
  assert.equal(invalid.reads.length, 0);
  const bytes = await createDispatchEntriesPdf([{ ...row(1), voucherDate: '2025-12-24' }], new URLSearchParams('fy=2025-26&state=PENDING'));
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const text = (await (await pdf.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
    assert.match(text, /FY 2025-26/);
    assert.match(text, /2025-04-01 to 2026-03-31/);
    assert.match(text, /2025-12-24/);
    assert.doesNotMatch(text, /Document dates: 2026-04-01/);
  } finally { await pdf.destroy(); }
});

test('invalid, unauthorized, over-limit, aborted and failed exports return errors without partial downloads', async () => {
  const denied = await route([], { allowed: false });
  assert.equal((await denied.POST(request(''))).status, 403);
  assert.equal(denied.reads.length, 0);
  const invalid = await route([]);
  assert.equal((await invalid.POST(request('from=invalid'))).status, 400);
  assert.equal((await invalid.POST(request('', 'html'))).status, 400);
  assert.equal(invalid.reads.length, 0);
  const large = await route(new Array(5001));
  assert.equal((await large.POST(request(''))).status, 422);
  assert.equal(large.renders.length, 0);
  assert.equal(large.reads.length, 1, 'Over-limit exports do not run quantity calculations');
  const largeCsv = await route(new Array(50001));
  assert.equal((await largeCsv.POST(request('', 'csv'))).status, 422);
  assert.equal(largeCsv.reads.length, 1);
  const failed = await route([row(1)], { renderFailure: true });
  const response = await failed.POST(request(''));
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('Content-Disposition'), null);
  const controller = new AbortController(); controller.abort();
  const aborted = await route([], { readFailure: controller.signal.reason });
  assert.equal((await aborted.POST(request('', 'pdf', controller.signal))).status, 504);
  const timedOut = await route([], { readFailure: Object.assign(Error('Execution timeout'), { code: 50 }) });
  assert.equal((await timedOut.POST(request(''))).status, 504);
  const authOutage = await route([], { authFailure: Object.assign(Error('private connection detail'), { name: 'MongoNetworkTimeoutError' }) });
  const authResponse = await authOutage.POST(request(''));
  assert.equal(authResponse.status, 503);
  assert.doesNotMatch((await authResponse.json()).error, /private/);
});
