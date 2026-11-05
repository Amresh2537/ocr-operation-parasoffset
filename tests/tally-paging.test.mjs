import './helpers/mock-tally-transport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readChangedVouchers } from '../bridge/tally.mjs';
import { tallyExportForRequest } from './helpers/tally-export.mjs';

const company = '<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>';
const record = id => `<VOUCHER><GUID>v-${id}</GUID><MASTERID>${id}</MASTERID><ALTERID>${id + 100}</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${id}</VOUCHERNUMBER><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book ${id}</STOCKITEMNAME><BASICUSERDESCRIPTION>S.NO:- ${id}, JOB:- ${id}</BASICUSERDESCRIPTION><ACTUALQTY>10 Nos</ACTUALQTY></ALLINVENTORYENTRIES.LIST></VOUCHER>`;
const config = { bridgeId: 'test', tallyUrl: 'http://tally', companyName: 'PARAS', watermark: 0, voucherTypes: ['Sales'], reportOnly: true, tallyTimeoutSeconds: 25 };
const fixture = count => `<ENVELOPE>${Array.from({ length: count }, (_, i) => record(i + 1)).join('')}</ENVELOPE>`;
const selectedIds = body => [...body.matchAll(/\$MasterID = (\d+)/g)].map(match => Number(match[1]));

test('Tally itself receives detail requests of 20/20/1 and each completed page precedes the next read', async t => {
  const events = [], progress = [], source = fixture(41);
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    if (body.includes('BridgeCompanies')) return new Response(company);
    if (body.includes('BridgeVoucherIndex')) {
      const fields = [...body.matchAll(/<NATIVEMETHOD>(.*?)<\/NATIVEMETHOD>/g)].map(match => match[1]).join(',');
      assert.ok(!fields.includes('*') && !fields.includes('INVENTORY') && !fields.includes('LEDGER'));
      return new Response(tallyExportForRequest(source, body));
    }
    const ids = selectedIds(body);
    events.push(`read:${ids.length}`);
    assert.ok(ids.length > 0 && ids.length <= 20);
    return new Response(tallyExportForRequest(source, body));
  });
  const result = await readChangedVouchers(config, { onBatch: async batch => events.push(`upload:${batch.documents.length}`), onProgress: update => progress.push(update) });
  assert.deepEqual(events, ['read:20', 'upload:20', 'read:20', 'upload:20', 'read:1']);
  assert.equal(result.documents.length, 1);
  assert.equal(result.documentCount, 41);
  assert.equal(result.maxAlterId, 141);
  assert.ok(progress.some(update => update.stage === 'index_download' && update.bytes > 0));
  assert.ok(progress.some(update => update.stage === 'details_download' && update.bytes > 0));
});

test('a failed twenty-voucher read retries smaller read-only requests without missing or duplicating invoices', async t => {
  const source = fixture(21), requests = [], received = [], progress = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    if (body.includes('BridgeCompanies')) return new Response(company);
    if (!body.includes('BridgeVoucherIndex')) {
      const ids = selectedIds(body);
      requests.push(ids.length);
      if (ids.length === 20) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    }
    return new Response(tallyExportForRequest(source, body));
  });
  const result = await readChangedVouchers(config, { onBatch: async batch => received.push(...batch.documents.map(row => row.voucherGuid)), onProgress: update => progress.push(update) });
  received.push(...result.documents.map(row => row.voucherGuid));
  assert.deepEqual(requests, [20, 10, 10, 1]);
  assert.equal(received.length, 21);
  assert.equal(new Set(received).size, 21);
  assert.ok(progress.some(update => update.stage === 'retry'));
});

test('missing, duplicate, changed and unrequested Tally detail rows fail before that page can upload', async t => {
  for (const [name, transform] of [
    ['missing', xml => xml.replace(record(2), '')],
    ['duplicate', xml => xml.replace('</ENVELOPE>', `${record(1)}</ENVELOPE>`)],
    ['changed', xml => xml.replace('<ALTERID>101</ALTERID>', '<ALTERID>500</ALTERID>')],
    ['unexpected', xml => xml.replace('</ENVELOPE>', `${record(3)}</ENVELOPE>`)],
  ]) await t.test(name, async t => {
    let uploaded = 0;
    t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
      if (body.includes('BridgeCompanies')) return new Response(company);
      const xml = tallyExportForRequest(fixture(2), body);
      return new Response(body.includes('BridgeVoucherIndex') ? xml : transform(xml));
    });
    await assert.rejects(readChangedVouchers(config, { onBatch: async () => uploaded++ }), /checkpoint|while reading/);
    assert.equal(uploaded, 0);
  });
});

test('real Tally CMPINFO counts do not become unexpected vouchers or inflate the index', async t => {
  const source = fixture(20);
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    if (body.includes('BridgeCompanies')) return new Response(company);
    const xml = tallyExportForRequest(source, body).replace('<ENVELOPE>', '<ENVELOPE><BODY><DESC><CMPINFO><VOUCHER>14</VOUCHER></CMPINFO></DESC><DATA>');
    return new Response(xml.replace('</ENVELOPE>', '</DATA></BODY></ENVELOPE>'));
  });
  const result = await readChangedVouchers(config);
  assert.equal(result.documentCount, 20);
  assert.equal(result.diagnostics.vouchersRead, 20);
  assert.equal(result.documents.length, 20);
  assert.equal(result.maxAlterId, 120);
});

test('a stalled detail download aborts at the configured deadline and names its exact stage', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let started;
  const detailStarted = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    if (body.includes('BridgeCompanies')) return new Response(company);
    if (body.includes('BridgeVoucherIndex')) return new Response(tallyExportForRequest(fixture(1), body));
    started();
    return new Response(new ReadableStream({ pull() {} }));
  });
  const failed = assert.rejects(readChangedVouchers(config), error => error.code === 'TALLY_READ_TIMEOUT' && /detail batch 1.*25 seconds/.test(error.message));
  await detailStarted;
  t.mock.timers.tick(25_000);
  await failed;
});

test('a company connection timeout is distinguished from voucher export or hosted-token errors', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const failed = assert.rejects(readChangedVouchers(config), /Company connection test: Tally did not respond within 25 seconds/);
  t.mock.timers.tick(25_000);
  await failed;
});

test('large invoice metadata splits app uploads by bytes while each voucher remains complete', async t => {
  const padding = 'x'.repeat(1_650_000);
  const source = fixture(2).replaceAll('</VOUCHER>', `<EXTRA>${padding}</EXTRA></VOUCHER>`);
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => new Response(body.includes('BridgeCompanies') ? company : tallyExportForRequest(source, body)));
  const uploaded = [];
  const result = await readChangedVouchers(config, { onBatch: async batch => {
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) < 3.1 * 1024 * 1024);
    uploaded.push(...batch.documents);
  } });
  assert.equal(uploaded.length, 1);
  assert.equal(result.documents.length, 1);
  assert.equal(result.documentCount, 2);
  assert.ok(uploaded[0].source.tallyXml.includes(padding));
  assert.ok(result.documents[0].source.tallyXml.includes(padding));
});

test('a single oversized voucher fails explicitly instead of silently dropping source data', async t => {
  const source = fixture(1).replace('</VOUCHER>', `<EXTRA>${'x'.repeat(3.2 * 1024 * 1024)}</EXTRA></VOUCHER>`);
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => new Response(body.includes('BridgeCompanies') ? company : tallyExportForRequest(source, body)));
  let uploads = 0;
  await assert.rejects(readChangedVouchers(config, { onBatch: async () => uploads++ }), /safe single-voucher upload size.*No source was truncated/);
  assert.equal(uploads, 0);
});
