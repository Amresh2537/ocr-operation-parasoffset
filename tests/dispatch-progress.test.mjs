import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { dispatchProgressSummary, dispatchReceiptStatus } from '../src/lib/dispatch-progress.mjs';

const documents = [
  { _id: 'Delivery Challan', count: 179, firstDate: '2026-04-01', lastDate: '2026-04-28' },
  { _id: 'GST SALE', count: 281, firstDate: '2026-04-01', lastDate: '2026-04-29' },
];
const states = [
  { _id: 'REVIEW_REQUIRED', count: 735, reportOnlyCount: 735 },
  { _id: 'SOURCE_CHANGED_AFTER_POST', count: 51, reportOnlyCount: 51 },
  { _id: 'ERROR', count: 4, reportOnlyCount: 4 },
  { _id: 'ALREADY_RECORDED', count: 94, reportOnlyCount: 94 },
];

test('progress separates received vouchers, pending item lines and existing ERP records', () => {
  const progress = dispatchProgressSummary(documents, states);
  assert.equal(progress.documents, 460);
  assert.equal(progress.deliveryNotes, 179);
  assert.equal(progress.otherVouchers, 281);
  assert.equal(progress.totalLines, 884);
  assert.equal(progress.pending, 790);
  assert.equal(progress.recorded, 94);
  assert.equal(progress.posted, 0);
  assert.equal(progress.recordedPercent, 11);
  assert.equal(progress.reportOnlyLines, 884);
  assert.equal(progress.firstVoucherDate, '2026-04-01');
  assert.equal(progress.lastVoucherDate, '2026-04-29');
  assert.equal(progress.sourceTotal, null);
  assert.equal(progress.remainingToReceive, null, 'no fabricated zero remaining or receipt percentage');
});

test('empty and mixed state counts preserve pending writes and verification while excluding optional/rejected', () => {
  const empty = dispatchProgressSummary([], []);
  assert.equal(empty.pending, 0);
  assert.equal(empty.recordedPercent, 0);
  assert.equal(empty.firstVoucherDate, null);
  const progress = dispatchProgressSummary([], [
    { _id: 'POSTED', count: 2 }, { _id: 'REJECTED', count: 3 }, { _id: 'SOURCE_OPTIONAL', count: 4 },
    { _id: 'READY_TO_POST', count: 5 }, { _id: 'VERIFICATION_REQUIRED', count: 6 },
    { _id: 'POSTING', count: 1 }, { _id: 'UNPROCESSED', count: 2 },
  ]);
  assert.equal(progress.totalLines, 23);
  assert.equal(progress.recorded, 2);
  assert.equal(progress.excluded, 7);
  assert.equal(progress.pending, 14);
  assert.equal(progress.awaitingProcessing, 14);
});

test('force-closed lines remain accounted for without inflating ERP recorded totals', () => {
  const progress = dispatchProgressSummary([], [
    { _id: 'FORCE_CLOSED', count: 3 }, { _id: 'POSTED', count: 2 },
    { _id: 'REVIEW_REQUIRED', count: 4 }, { _id: 'REJECTED', count: 1 },
  ]);
  assert.equal(progress.forceClosed, 3);
  assert.equal(progress.recorded, 2);
  assert.equal(progress.pending, 4);
  assert.equal(progress.awaitingProcessing, 0);
  assert.equal(progress.totalLines, progress.recorded + progress.forceClosed + progress.pending + progress.excluded);
});

test('an unfinished old batch is not shown as actively receiving and a received batch is not a complete sync', () => {
  const now = '2026-11-06T06:00:00Z';
  assert.equal(dispatchReceiptStatus({ status: 'RECEIVING', startedAt: '2026-11-06T05:59:00Z' }, now), 'Receiving batch');
  assert.equal(dispatchReceiptStatus({ status: 'RECEIVING', startedAt: '2026-11-05T06:00:00Z' }, now), 'Batch unfinished · no recent receipt');
  assert.equal(dispatchReceiptStatus({ status: 'RECORDED' }, now), 'Latest batch received');
  assert.equal(dispatchReceiptStatus({ status: 'FAILED' }, now), 'Latest batch failed');
  assert.equal(dispatchReceiptStatus({}, now), 'No sync batch recorded');
});

let permitted = true;
let reads = [];
let failReads = false;
const services = {
  canAccessDispatch: async () => permitted,
  errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  database: async () => ({ collection(name) {
    if (failReads) throw new Error('Database unavailable');
    return {
      aggregate(pipeline) { reads.push({ name, pipeline }); return { async toArray() { return name === 'dispatch_documents' ? documents : states; } }; },
      async findOne(filter, options) { reads.push({ name, filter, options }); return name === 'dispatch_documents' ? { sourceUpdatedAt: new Date('2026-11-06T05:59:00Z') } : { status: 'RECEIVING', startedAt: new Date('2026-11-06T05:59:00Z') }; },
    };
  } }),
};
const { GET } = await applicationModule('src/app/api/dispatch/progress/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js']));

test('progress endpoint requires dispatch access before reading and ignores the selected daily date', async () => {
  permitted = false; reads = [];
  assert.equal((await GET(new Request('http://local/api/dispatch/progress'))).status, 403);
  assert.equal(reads.length, 0);
  permitted = true;
  const response = await GET(new Request('http://local/api/dispatch/progress?date=2026-11-06'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.documents, 460);
  assert.equal(body.pending, 790);
  assert.equal(body.from, '2026-04-01');
  assert.equal(body.remainingToReceive, null);
  const lineRead = reads.find(row => row.name === 'dispatch_lines');
  assert.deepEqual(lineRead.pipeline[0].$match, { voucherDate: { $gte: body.from, $lte: body.to }, sourcePresent: true, quantityRole: { $ne: 'charge_only' } });
  assert.equal(reads.filter(row => row.name === 'dispatch_sync_runs').length, 1, 'batches supply status only; their receipt counts are never summed');
});

test('progress read failures return unavailable rather than a successful zero count', async () => {
  failReads = true;
  const response = await GET(new Request('http://local/api/dispatch/progress'));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, 'Database unavailable');
  failReads = false;
});
