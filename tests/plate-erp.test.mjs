import test from 'node:test';
import assert from 'node:assert/strict';
import { plateDate, exactPlateItems, plateWritePlan, matchingPlateBatch, tallyPlateDay } from '../src/lib/plate-erp-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const row = { rowId: 'row1', included: true, action: 'made', workDate: '2026-07-05', sets: 2, colours: 4, writtenPlates: null, component: 'Front cover', itemKey: 'fms:17' };
const candidate = { cardId: '42', jobCardNumber: 1226, items: [{ key: 'fms:17', name: 'Front Cover', fmsEntryId: 17 }] };
const record = { _id: 'register', status: 'approved', contentHash: 'sourcehash', rows: [row], verified: [{ rowId: 'row1', candidate }] };
test('plate date accepts ISO and endpoint format and rejects impossible/missing dates', () => {
  assert.equal(plateDate('2026-07-05'), '05/07/2026');
  assert.equal(plateDate('05/07/2026'), '05/07/2026');
  for (const date of ['2026-02-29', '2026-04-31', '05/07/26', '2026/07/05', '05-07/2026', '2026-07-05T00:00:00Z', '13/31/2026', null]) assert.throws(() => plateDate(date));
  assert.equal(plateDate('2028-02-29'), '29/02/2028');
});

test('typed and pasted register dates normalize without changing day/month order', () => {
  for (const date of ['05-07-2026', '5-7-2026', '5 - 07 - 2026', '5/7/2026', '2026-7-5', ' 5 / 07 / 2026 ', '2026 - 7 - 05', '2026\u201107\u201105', '\u200e05/07/2026\u200f', '05\u204407\u20442026', '\uff10\uff15/\uff10\uff17/\uff12\uff10\uff12\uff16']) {
    assert.equal(plateDate(date), '05/07/2026', date);
    assert.equal(plateWritePlan(record, { ...row, workDate: date }, candidate).payload.date, '05/07/2026');
  }
  assert.equal(plateDate('7/5/2026'), '07/05/2026');
  assert.equal(plateDate('26-10-2026'), '26/10/2026');
  assert.equal(plateDate('7-5-2026'), '07/05/2026');
  for (const date of ['31-02-2026', '31 / 4 / 2026', '2026\u20112\u201129', '0/7/2026', '5/0/2026']) assert.throws(() => plateDate(date), /valid calendar date/);
});
test('exact endpoint names and FMS identities are preserved, including FMS job number', () => {
  const items = exactPlateItems({ jobCardId: 1325, jobNames: [{ name: 'SET-152 SURBHI THF 1KG ASSORTED KAJU KATLI', fmsEntryId: 15975, jobNo: 2440, sentToPrinting: 'YES', sentToPrintingDate: '30/09/2026' }] }, 1325, { jobDescription: 'Surbhi THF 1kg' });
  assert.equal(items[0].key, 'fms:15975');
  assert.equal(items[0].jobNumber, '2440');
  assert.equal(items[0].name, 'SET-152 SURBHI THF 1KG ASSORTED KAJU KATLI');
  assert.throws(() => exactPlateItems({ jobCardId: 9, jobNames: [] }, 1325, row));
});
test('payload uses internal card ID, exact ERP name, positive reviewed count and date; cancellations are not additions', () => {
  const plan = plateWritePlan(record, row, candidate);
  assert.equal(plan.path, '/api/plate-additions/from-job-card');
  assert.equal(plan.payload.jobCardId, 42);
  assert.equal(plan.payload.jobName, 'Front Cover');
  assert.equal(plan.payload.date, '05/07/2026');
  assert.equal(plan.payload.platesCount, 8);
  assert.equal(plateWritePlan(record, { ...row, writtenPlates: 3 }, candidate).payload.platesCount, 3);
  assert.equal(plateWritePlan(record, { ...row, action: 'cancelled' }, candidate), null);
  assert.throws(() => plateWritePlan(record, { ...row, writtenPlates: 0 }, candidate));
  assert.throws(() => plateWritePlan(record, { ...row, action: 'unclear' }, candidate));
  const duplicate = { ...candidate, items: [...candidate.items, { key: 'fms:18', name: 'Front Cover', fmsEntryId: 18 }] };
  const direct = plateWritePlan(record, row, duplicate);
  assert.equal(direct.path, '/api/plate-additions'); assert.equal(direct.payload.fmsEntryId, 17);
});
test('daily total filters exact batch date and sums numeric quantities without writing daily logs', () => {
  assert.equal(tallyPlateDay([{ date: '05/07/2026', platesCount: 8 }, { date: '06/07/2026', platesCount: 100 }, { date: '05/07/2026', platesCount: '3' }], '2026-07-05'), 11);
});

test('plate receipts without an FMS identity must prove the exact card and job name', () => {
  const fallback = { ...candidate, items: [{ key: 'name:Front Cover', name: 'Front Cover', fmsEntryId: null }] };
  const plan = plateWritePlan(record, { ...row, itemKey: 'name:Front Cover' }, fallback);
  const receipt = { id: 1, date: plan.payload.date, platesCount: 8, notes: plan.marker, jobCardId: 999, jobName: 'Other item' };
  assert.equal(matchingPlateBatch(receipt, plan), false);
  assert.equal(matchingPlateBatch({ ...receipt, jobCardId: 42, jobName: 'Front Cover' }, plan), true);
  assert.equal(matchingPlateBatch({ ...receipt, jobCardId: undefined, jobName: undefined }, plan), false);
});
const services = { database: async () => { throw new Error('Use isolated test DB'); }, erpRequest: async () => { throw new Error('No real ERP requests in tests'); }, verifyPlateSelection: async () => candidate };
const { submitApprovedPlates } = await applicationModule('src/lib/plate-save.js', services, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/plate-erp.js']));
function harness({ failRow, timeout = false } = {}) {
  const attempts = new Map(), batches = [], calls = [], updates = [];
  const collection = {
    async updateOne(filter, update) {
      let item = attempts.get(filter._id);
      if (!item && update.$setOnInsert) { item = structuredClone(update.$setOnInsert); attempts.set(filter._id, item); }
      if (item && (!filter.status || filter.status === item.status)) Object.assign(item, structuredClone(update.$set || {}));
    },
    async findOne(filter) { return structuredClone(attempts.get(filter._id)); },
    async findOneAndUpdate(filter, update) {
      const item = attempts.get(filter._id);
      if (!item || !filter.status.$in.includes(item.status)) return null;
      Object.assign(item, structuredClone(update.$set)); return structuredClone(item);
    },
  };
  const db = { collection: name => name === 'plate_save_attempts' ? collection : { updateOne: async (_filter, update) => updates.push(update.$set) } };
  let reject = Boolean(failRow);
  const request = async (method, path, payload) => {
    calls.push({ method, path, payload });
    if (method === 'GET') return { code: 200, body: [...batches] };
    const batch = { id: batches.length + 1, fmsEntryId: 17, date: payload.date, platesCount: payload.platesCount, notes: payload.notes };
    if (failRow && payload.notes.includes(failRow) && reject) {
      reject = false;
      if (timeout) { batches.push(batch); throw new Error('Timeout after ERP commit'); }
      return { code: 422, body: {} };
    }
    batches.push(batch); return { code: 201, body: batch };
  };
  return { db, request, verify: async () => candidate, batches, calls, attempts, updates };
}
async function live(fn) { const previous = process.env.PLATE_ERP_WRITE_MODE; process.env.PLATE_ERP_WRITE_MODE = 'live'; try { await fn(); } finally { if (previous === undefined) delete process.env.PLATE_ERP_WRITE_MODE; else process.env.PLATE_ERP_WRITE_MODE = previous; } }
test('separate live switch and approval gate block all ERP activity', async () => {
  const previous = process.env.PLATE_ERP_WRITE_MODE; process.env.PLATE_ERP_WRITE_MODE = 'off';
  try { await assert.rejects(submitApprovedPlates(record, {}, harness()), /live mode is off/); } finally { if (previous === undefined) delete process.env.PLATE_ERP_WRITE_MODE; else process.env.PLATE_ERP_WRITE_MODE = previous; }
  await live(async () => { const h = harness(); await assert.rejects(submitApprovedPlates({ ...record, status: 'review' }, {}, h), /Approve/); assert.equal(h.calls.length, 0); });
});
test('repeat submission and concurrent requests cannot create a second ERP batch', async () => live(async () => {
  const h = harness();
  await Promise.all([submitApprovedPlates(record, { userId: '7' }, h), submitApprovedPlates(record, { userId: '7' }, h)]);
  const again = await submitApprovedPlates(record, {}, h);
  assert.equal(again.erpStatus, 'saved'); assert.equal(h.batches.length, 1);
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1);
}));
test('timeout after ERP commit is reconciled by source marker without a duplicate post', async () => live(async () => {
  const h = harness({ failRow: 'row1', timeout: true });
  assert.equal((await submitApprovedPlates(record, {}, h)).erpStatus, 'unknown');
  assert.equal((await submitApprovedPlates(record, {}, h)).erpStatus, 'saved');
  assert.equal(h.calls.filter(call => call.method === 'POST').length, 1);
}));
test('unresolved writes stay held and mismatched receipts do not claim ERP success', async () => live(async () => {
  const h = harness();
  h.request = async method => method === 'GET' ? { code: 200, body: [] } : { code: 200, body: { id: 5, fmsEntryId: 999, date: '05/07/2026', platesCount: 8 } };
  assert.equal((await submitApprovedPlates(record, {}, h)).erpStatus, 'unknown');
  const held = await submitApprovedPlates(record, {}, h);
  assert.equal(held.erpStatus, 'unknown'); assert.match(held.results[0].message, /No automatic retry/);
}));
test('partial saves retry only the definitively failed row; cancelled plates never post', async () => live(async () => {
  const second = { ...row, rowId: 'row2' }, cancelled = { ...row, rowId: 'row3', action: 'cancelled' };
  const multiple = { ...record, rows: [row, second, cancelled], verified: [...record.verified, { rowId: 'row2', candidate }] };
  const h = harness({ failRow: 'row2' });
  assert.equal((await submitApprovedPlates(multiple, {}, h)).erpStatus, 'partial');
  const result = await submitApprovedPlates(multiple, {}, h);
  assert.equal(result.erpStatus, 'saved'); assert.equal(result.cancellationsExcluded, 1);
  assert.equal(h.batches.length, 2);
  assert.equal(h.calls.filter(call => call.method === 'POST' && call.payload.notes.includes('row1')).length, 1);
}));
test('all dates and ERP selections are validated before the first write', async () => live(async () => {
  const h = harness(), badRow = { ...row, rowId: 'row2', workDate: '2026-02-30' };
  const invalid = { ...record, rows: [row, badRow], verified: [...record.verified, { rowId: 'row2', candidate }] };
  await assert.rejects(submitApprovedPlates(invalid, {}, h), /calendar/);
  assert.equal(h.calls.length, 0);
  const plan = plateWritePlan(record, row, candidate);
  assert.equal(matchingPlateBatch({ id: 1, fmsEntryId: 17, date: plan.payload.date, platesCount: 8, notes: plan.marker }, plan), true);
}));

test('scoped save ignores incomplete siblings, preserves prior receipts and finishes only after every row completes', async () => {
  process.env.PLATE_ERP_WRITE_MODE = 'live';
  const h = harness();
  const second = { ...row, rowId: 'row2', workDate: null, sets: null, colours: null };
  const partial = { ...record, status: 'review', approvedRowIds: ['row1'], rows: [row, second] };
  const first = await submitApprovedPlates(partial, {}, { ...h, rowIds: ['row1'] });
  assert.equal(first.erpStatus, 'partial');
  assert.equal(h.batches.length, 1);
  assert.deepEqual(first.results.map(result => result.rowId), ['row1']);
  const afterFirst = { ...partial, erpResults: first.results };
  const repeat = await submitApprovedPlates(afterFirst, {}, { ...h, rowIds: ['row1'] });
  assert.equal(repeat.erpStatus, 'partial');
  assert.equal(h.batches.length, 1);
  await assert.rejects(submitApprovedPlates(afterFirst, {}, { ...h, rowIds: ['row2'] }), /Confirm the selected rows/);
  const fixedSecond = { ...row, rowId: 'row2' };
  const ready = { ...afterFirst, rows: [row, fixedSecond], approvedRowIds: ['row1', 'row2'], verified: [...record.verified, { rowId: 'row2', candidate }] };
  const last = await submitApprovedPlates(ready, {}, { ...h, rowIds: ['row2'] });
  assert.equal(last.erpStatus, 'saved');
  assert.deepEqual(last.results.map(result => result.rowId), ['row1', 'row2']);
  assert.equal(h.batches.length, 2);
});
test('individual cancellation completes without ERP calls or plate additions', async () => {
  process.env.PLATE_ERP_WRITE_MODE = 'live';
  const h = harness();
  const cancelled = { ...row, rowId: 'cancelled', action: 'cancelled' };
  const partial = { ...record, status: 'review', rows: [row, cancelled], approvedRowIds: ['cancelled'] };
  const result = await submitApprovedPlates(partial, {}, { ...h, rowIds: ['cancelled'] });
  assert.equal(result.erpStatus, 'partial');
  assert.equal(result.results[0].status, 'skipped');
  assert.equal(h.calls.length, 0);
});

test('partial-register recovery without explicit scope saves only confirmed pending rows', async () => {
  process.env.PLATE_ERP_WRITE_MODE = 'live';
  const h = harness();
  const partial = { ...record, status: 'review', approvedRowIds: ['row1'], rows: [row, { ...row, rowId: 'unconfirmed', workDate: null }] };
  const result = await submitApprovedPlates(partial, {}, h);
  assert.equal(result.erpStatus, 'partial');
  assert.equal(h.batches.length, 1);
  assert.deepEqual(result.results.map(item => item.rowId), ['row1']);
});
