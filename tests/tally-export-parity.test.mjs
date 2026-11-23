import './helpers/mock-tally-transport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readChangedVouchers } from '../bridge/tally.mjs';
import { normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';
import { compressDispatchSources, expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { tallyExportForRequest } from './helpers/tally-export.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const { tallyBatchSchema } = await applicationModule('src/lib/dispatch-bridge.js', {}, new Set());

// Constructed source: this tests transport and storage contracts, not live Tally.
const parityVoucher = await readFile(new URL('../fixtures/tally-export-parity.xml', import.meta.url), 'utf8');

test('nested exporter fields survive bridge request, ingest schema, server normalization and storage encoding', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.body.includes('BridgeCompanies')) return new Response('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company-1</GUID></COMPANY></ENVELOPE>');
    if (!options.body.includes('BridgeVoucherIndex')) {
      for (const method of ['ALLINVENTORYENTRIES.BASICUSERDESCRIPTION.*', 'ALLINVENTORYENTRIES.BATCHALLOCATIONS.*', 'INVENTORYENTRIES.ORDERALLOCATIONS.*', 'ALLLEDGERENTRIES.BILLALLOCATIONS.*', 'BASICBUYERADDRESS.*', 'EWAYBILLDETAILS.TRANSPORTERDETAILS.*']) {
        assert.ok(options.body.includes(`<NATIVEMETHOD>${method}</NATIVEMETHOD>`), method);
      }
    }
    return new Response(tallyExportForRequest(`<ENVELOPE>${parityVoucher}</ENVELOPE>`, options.body));
  });
  const result = await readChangedVouchers({ companyName: 'PARAS', tallyUrl: 'http://test', bridgeId: 'parity', voucherTypes: ['GST SALE'], watermark: 0, reportOnly: true });
  const batch = tallyBatchSchema.parse({ ...result, syncId: '11111111-1111-4111-8111-111111111111', previousAlterId: 0, reportOnly: true });
  const before = normalizeTallySource(batch.documents[0]);
  const stored = expandDispatchSources(JSON.parse(JSON.stringify(compressDispatchSources(before))));
  assert.deepEqual(stored, before);
  const invoice = stored.source.invoice, details = stored.lines[0].source.details;
  assert.equal(invoice.buyerName, 'Buyer'); assert.equal(invoice.consigneeName, 'Receiver');
  assert.equal(invoice.lrNumber, '00042'); assert.equal(invoice.lrDate, '2026-10-23');
  assert.deepEqual(invoice.partyAmounts, ['-100']);
  assert.equal(invoice.ledgers[0].isPartyLedger, 'Yes');
  assert.deepEqual(invoice.ledgers[0].billAllocations, [{ name: 'REF01', billType: 'New Ref', amount: '-95' }]);
  assert.equal(details.discount, '10'); assert.equal(details.rateUnit, 'Nos');
  assert.deepEqual(details.jobReferences, ['1118', '1119']); assert.deepEqual(details.serialReferences, ['2293', '2294']);
  assert.deepEqual(details.lotReferences, ['001']); assert.equal(details.isbn, '9789353762889');
  assert.deepEqual(details.gstRateEvidence, ['5', 'Based on Value']);
  assert.deepEqual(details.trackingNumbers, ['DN/01']);
  assert.deepEqual(details.batches, [{ godown: 'Main', batch: 'Batch 01', actualQty: '10 Nos', billedQty: '9 Nos', amount: '90', orderNo: '00042', trackingNumber: 'DN/01' }]);
  assert.deepEqual(details.orders, [{ orderNo: '00043', orderDate: '20261001', dueDate: '20261030', actualQty: '10 Nos', billedQty: '9 Nos', amount: '90' }]);
  assert.deepEqual(stored.lines[1].source.details.jobReferences, []);
  assert.deepEqual(stored.lines[1].source.details.batches, []);
  assert.equal(stored.source.inventoryEntriesRead, 3); assert.equal(stored.source.inventoryEntriesMapped, 2);
  assert.equal(stored.source.originalVoucher.tallyXml, parityVoucher);
  assert.equal(stored.source.originalVoucher.sha256, createHash('sha256').update(parityVoucher).digest('hex'));
  assert.equal(stored.lines[0].quantity, 10); assert.equal(stored.lines[0].billedQuantity, 9);
});

test('server can recover allocations from older bridge XML without replacing richer existing evidence', () => {
  const document = { source: {}, lines: [{ itemName: 'BOX', description: '', source: { details: { custom: 'keep' }, tallyXml: '<DISCOUNT>0</DISCOUNT><BATCHALLOCATIONS.LIST><ORDERNO>00042</ORDERNO></BATCHALLOCATIONS.LIST>' } }] };
  const normalized = normalizeTallySource(document);
  assert.equal(normalized.lines[0].source.details.discount, '0');
  assert.equal(normalized.lines[0].source.details.batches[0].orderNo, '00042');
  assert.equal(normalized.lines[0].source.details.custom, 'keep');
  assert.equal(document.lines[0].source.details.discount, undefined);
});
