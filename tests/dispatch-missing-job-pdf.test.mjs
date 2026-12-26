import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissingJobPdf, missingJobPdfSummary } from '../src/lib/dispatch-missing-job-pdf.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const row = index => ({ _id: `line-${index}`, companyKey: 'sample', voucherGuid: `document-${index}`, voucherNumber: `DN-${index}-END`,
  voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-24', partyName: 'Example Publisher', itemName: `History Reader ${index}`,
  quantity: 10, unit: 'Nos', processingState: 'UNPROCESSED' });

test('PDF summary counts distinct documents and keeps quantities in separate units', () => {
  const summary = missingJobPdfSummary([row(1), { ...row(2), voucherGuid: 'document-1', quantity: 2, unit: 'Kg' },
    { ...row(3), quantity: null }, { ...row(4), suggestedMatch: { jobCardNo: 123 } }]);
  assert.equal(summary.entries, 4);
  assert.equal(summary.documents, 3);
  assert.equal(summary.clients, 1);
  assert.equal(summary.suggestions, 1);
  assert.equal(summary.invalidQuantities, 1);
  assert.deepEqual(summary.quantities, [['Kg', 2], ['Nos', 20]]);
});

test('generated PDF includes all entries, repeated headers, page counts and the end of long notes', async () => {
  const rows = Array.from({ length: 60 }, (_, index) => row(index));
  rows[1].description = 'LONG-ITEM-'.repeat(200) + 'END-OF-LONG-ITEM';
  rows[2].flags = [{ severity: 'block', code: 'missing_dispatch_order', reason: 'Check the JC and serial number. '.repeat(150) + 'END-OF-LONG-NOTE' }];
  rows[3].partyName = 'हिंदी प्रकाशन'; rows[3].itemName = 'हिंदी पुस्तक';
  const bytes = await createMissingJobPdf(rows, new URLSearchParams('from=2026-12-01&to=2026-12-25&party=Example+Publisher'), { generatedAt: new Date('2026-12-26T09:00:00Z') });
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  try {
    assert.ok(pdf.numPages > 1);
    const texts = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      const text = content.items.map(item => item.str).join(' '); texts.push(text);
      assert.match(text, /Missing JOB \/ JC summary/);
      assert.ok(text.includes(`Page ${page} of ${pdf.numPages}`));
      for (const item of content.items) if (item.str.trim()) {
        assert.ok(item.transform[4] >= 30, 'Text must remain inside the left page margin');
        assert.ok(item.transform[4] + item.width < 820, 'Text must remain inside the right page margin');
        assert.ok(item.transform[5] > 8, 'Text must not clip below the footer');
      }
    }
    const text = texts.join(' ');
    for (const entry of rows) assert.ok(text.includes(entry.voucherNumber), `Missing document ${entry.voucherNumber}`);
    assert.match(text.replace(/\s+/g, ''), /END-OF-LONG-ITEM/);
    assert.match(text, /END-OF-LONG-NOTE/);
    assert.match(text, /[\u0900-\u097f]/);
    assert.match(text, /2026-12-01 to 2026-12-25/);
    assert.match(text, /Source quantities/);
  } finally { await pdf.destroy(); }
});

test('empty selections produce a valid one-page summary; aborted generation does not succeed', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = await createMissingJobPdf([], new URLSearchParams());
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    assert.equal(pdf.numPages, 1);
    assert.match((await (await pdf.getPage(1)).getTextContent()).items.map(item => item.str).join(' '), /No entries match/);
  } finally { await pdf.destroy(); }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(createMissingJobPdf([row(1)], new URLSearchParams(), { signal: controller.signal }));
});

async function route(rows, allowed = true, renderFailure = false) {
  const reads = [], renders = [];
  const app = await applicationModule('src/app/api/dispatch/missing-job-summary/route.js', {
    canAccessDispatch: async () => allowed,
    scheduleMongoRead: async work => work(),
    database: async () => ({ collection: name => { assert.equal(name, 'dispatch_lines'); return { aggregate: pipeline => { reads.push(pipeline); return { toArray: async () => rows }; } }; } }),
    missingJobPdfLimit: 5000,
    createMissingJobPdf: async (entries, params) => { if (renderFailure) throw Error('PDF generation failed'); renders.push({ entries, params }); return Buffer.from('%PDF-summary'); },
  }, new Set(['src/lib/mode.js', 'src/lib/mongodb.js', 'src/lib/mongo-work.mjs', 'src/lib/dispatch-missing-job-pdf.mjs']));
  return { ...app, reads, renders };
}
const request = filters => new Request('http://local/api/dispatch/missing-job-summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filters }) });

test('PDF endpoint exports every matching page and enforces missing-JC scope with the selected filters', async () => {
  const app = await route(Array.from({ length: 62 }, (_, index) => row(index)));
  const response = await app.POST(request('page=2&missingJob=0&showSuccessful=1&party=Buyer+A&party=Buyer+B&from=2026-12-01&to=2026-12-25&search=History'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/pdf');
  assert.match(response.headers.get('Content-Disposition'), /attachment; filename="missing-jc-summary-.*\.pdf"/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(app.renders[0].entries.length, 62);
  assert.equal(app.renders[0].params.get('missingJob'), '1');
  assert.equal(app.renders[0].params.get('page'), '1');
  assert.equal(app.renders[0].params.has('showSuccessful'), false);
  assert.deepEqual(app.renders[0].params.getAll('party'), ['Buyer A', 'Buyer B']);
  assert.ok(app.reads[0].some(stage => stage.$limit === 5001));
  assert.ok(app.reads[0].some(stage => stage.$skip === 0));
  assert.ok(JSON.stringify(app.reads[0][0]).includes('2026-12-01'));
});

test('unauthorized, invalid and oversized PDF requests do not create an incomplete report', async () => {
  const denied = await route([], false);
  assert.equal((await denied.POST(request(''))).status, 403);
  assert.equal(denied.reads.length, 0);
  const invalid = await route([]);
  assert.equal((await invalid.POST(request('from=invalid'))).status, 400);
  assert.equal(invalid.reads.length, 0);
  const large = await route(new Array(5001));
  assert.equal((await large.POST(request(''))).status, 422);
  assert.equal(large.renders.length, 0);
  const failure = await route([row(1)], true, true);
  const response = await failure.POST(request(''));
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('Content-Disposition'), null);
});
