import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { plateCandidates } from '../src/lib/plate-rules.mjs';
let record, calls, unauthenticated, race;
const row = { rowId: 'd853ccea-5da9-47ad-ad52-2b9d12dbfc44', page: 1, rawText: 'Original handwritten row', jobNumber: '1226', jobDescription: 'Surbhi THF 1kg', component: 'Top', sets: 1, colours: 5, writtenPlates: 5, size: '790 x 1030', specifications: 'CD CP 32mm 175#', workDate: '2026-09-30', action: 'made', uncertainties: [], reviewNote: '', included: true };
const cards = [{ id: 10, jobCardNumber: 1250, jobNumber: 1226, status: 'Artwork', productItems: [{ id: 20, nameOfJob: 'Surbhi THF 1kg' }] }];
const candidate = plateCandidates(cards, row)[0];
row.cardKey = candidate.cardKey; row.itemKey = 'fms:20';
const collection = {
  findOne: async () => structuredClone(record),
  findOneAndUpdate: async (filter, update) => {
    if (race || filter.version !== record.version || filter.status !== record.status) return null;
    record = { ...record, ...structuredClone(update.$set), version: record.version + update.$inc.version };
    return structuredClone(record);
  },
};
const services = {
  database: async () => ({ collection: () => collection }),
  requireErpSession: async () => { if (unauthenticated) throw Object.assign(new Error('Login required'), { status: 401 }); return { user: { userId: 7, phone: '919999999999', displayName: 'Reviewer' } }; },
  erpRequest: async (method, path) => { calls.push({ method, path }); return { code: 200, body: path.endsWith('/job-names') ? { jobCardId: 10, jobNames: [{ name: 'Surbhi THF 1kg', fmsEntryId: 20, jobNo: 1226 }] } : cards }; },
  plateId: id => id,
  publicPlateImport: item => ({ ...item, id: item._id }),
  errorResponse: (error, fallback) => Response.json({ error: error.message, issues: error.issues }, { status: error.status || fallback }),
};
const { POST } = await applicationModule('src/app/api/plates/imports/[id]/review/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/plate-processing.js', 'src/lib/http.js']));
function reset() { record = { _id: 'register', version: 1, status: 'review', rows: [structuredClone(row)] }; calls = []; unauthenticated = false; race = false; }
function submit(changes = {}, outer = {}) { return POST(new Request('http://localhost/api/plates/imports/register/review', { method: 'POST', body: JSON.stringify({ version: 1, approve: true, rows: [{ ...row, ...changes }], ...outer }) }), { params: Promise.resolve({ id: 'register' }) }); }
test('approval verifies fresh ERP IDs, preserves source, records actor and records pending submission without ERP writes', async () => {
  reset(); const response = await submit({ page: 9, rawText: 'Forged transcription' });
  assert.equal(response.status, 200);
  const result = (await response.json()).import;
  assert.equal(result.status, 'approved');
  assert.equal(result.erpStatus, 'pending');
  assert.equal(result.rows[0].page, 1);
  assert.equal(result.rows[0].rawText, row.rawText);
  assert.equal(result.approvedBy.userId, '7');
  assert.equal(result.verified[0].candidate.items[0].itemId, 20);
  assert.deepEqual(calls, [{ method: 'GET', path: '/api/job-cards' }, { method: 'GET', path: '/api/job-cards/10/job-names' }]);
});
test('stale versions, approved records and concurrent edits cannot overwrite approval', async () => {
  reset(); record.version = 2; assert.equal((await submit()).status, 409); assert.equal(calls.length, 0);
  reset(); record.status = 'approved'; assert.equal((await submit()).status, 409);
  reset(); race = true; assert.equal((await submit()).status, 409); assert.equal(record.status, 'review');
});
test('forged item, discarded original rows and absent login cannot approve', async () => {
  reset(); assert.equal((await submit({ itemKey: 'forged', reviewNote: 'Override' })).status, 400); assert.equal(record.status, 'review');
  reset(); assert.equal((await submit({}, { rows: [] })).status, 400);
  reset(); unauthenticated = true; assert.equal((await submit()).status, 401); assert.equal(calls.length, 0);
});
test('draft corrections save without ERP calls and discrepancies cannot be approved without a note', async () => {
  reset(); assert.equal((await submit({ writtenPlates: 3 }, { approve: false })).status, 200); assert.equal(record.status, 'review'); assert.equal(calls.length, 0);
  reset(); assert.equal((await submit({ writtenPlates: 3 })).status, 400); assert.equal(record.status, 'review');
});

test('approval rejects missing or impossible dates for plate additions', async () => {
  reset(); assert.equal((await submit({ workDate: null })).status, 400);
  reset(); assert.equal((await submit({ workDate: '2026-02-30' })).status, 400);
});

test('approval accepts corrected register dates in either supported order', async () => {
  for (const workDate of ['26-10-2026', '5-7-2026', '5 / 7 / 2026', '2026 - 7 - 5', '\u200e2026\u201107\u201105']) {
    reset();
    const response = await submit({ workDate }, { confirmed: true });
    assert.equal(response.status, 200, workDate);
    assert.equal(record.rows[0].workDate, workDate);
    assert.equal(record.status, 'approved');
  }
});
test('missing quantities and matches identify every blocked point before any ERP request', async () => {
  reset(); const second = { ...row, rowId: '592a9ca8-471b-4429-941f-0715778af842', component: 'Pocket', cardKey: '', itemKey: '' };
  record.rows.push(second);
  const response = await submit({}, { rows: [{ ...row, sets: null, writtenPlates: null, cardKey: '', itemKey: '' }, second] });
  assert.equal(response.status, 400); assert.equal(calls.length, 0); assert.equal(record.status, 'review');
  const body = await response.json(); assert.deepEqual(body.issues.map(issue => issue.point), [1, 2]);
  assert.match(body.issues[0].issues.join(' '), /Enter plate quantity/); assert.match(body.issues[1].issues.join(' '), /ERP item/);
});

test('four reviewed plate points and one reviewed cancellation approve together without posting plates', async () => {
  reset();
  const ids = ['d853ccea-5da9-47ad-ad52-2b9d12dbfc44', '592a9ca8-471b-4429-941f-0715778af842', '641fd2e1-6c8d-44ad-b209-6913be3b4ad2', '679c7a67-f93e-4216-9ce0-0b2092cd103c', '56d52745-3b4a-497d-a14b-e380e89bec1e'];
  const rows = ids.map((rowId, index) => ({ ...row, rowId, component: index === 4 ? 'BK plate' : `Form ${index + 1}`, reviewed: true, uncertainties: ['Faint description'], ...(index === 4 ? { action: 'cancelled', sets: null, colours: null, writtenPlates: null, cardKey: '', itemKey: '' } : {}) }));
  record.rows = structuredClone(rows);
  const response = await submit({}, { rows });
  assert.equal(response.status, 200);
  const result = (await response.json()).import;
  assert.equal(result.status, 'approved');
  assert.equal(result.verified.length, 5);
  assert.equal(result.verified[4].excludedFromErp, true);
  assert.ok(calls.every(call => call.method === 'GET'));
});
test('finishing points one to four still requires acknowledgement of cancelled point five', async () => {
  reset();
  const rows = Array.from({ length: 5 }, (_, index) => ({ ...row, rowId: `d853ccea-5da9-47ad-ad52-2b9d12dbfc4${index}`, reviewed: index < 4, uncertainties: ['Faint description'], ...(index === 4 ? { component: 'BK plate', action: 'cancelled', sets: null, colours: null, writtenPlates: null, cardKey: '', itemKey: '' } : {}) }));
  record.rows = structuredClone(rows);
  const response = await submit({}, { rows });
  assert.equal(response.status, 400);
  const result = await response.json();
  assert.deepEqual(result.issues.map(issue => issue.point), [5]);
  assert.match(result.issues[0].issues[0], /Reviewed/);
  assert.equal(calls.length, 0);
});

test('one register confirmation covers all uncertain points and cancellation without row checkboxes or notes', async () => {
  reset();
  const rows = Array.from({ length: 5 }, (_, index) => ({ ...row, rowId: `d853ccea-5da9-47ad-ad52-2b9d12dbfc4${index}`, reviewed: false, uncertainties: ['Faint description'], ...(index === 4 ? { action: 'cancelled', sets: null, colours: null, writtenPlates: null, cardKey: '', itemKey: '' } : { sets: null, colours: null, writtenPlates: 4 }) }));
  record.rows = structuredClone(rows);
  const response = await submit({}, { rows, confirmed: true });
  assert.equal(response.status, 200);
  const result = (await response.json()).import;
  assert.equal(result.status, 'approved');
  assert.equal(result.registerConfirmation.confirmedBy.userId, '7');
  assert.equal(result.registerConfirmation.version, 1);
  assert.ok(result.rows.every(row => row.reviewed === false));
  assert.ok(result.verified[0].issuesAcknowledged.includes('Faint description'));
  assert.equal(result.verified[4].excludedFromErp, true);
});
test('register confirmation cannot waive missing quantity or forged ERP selection', async () => {
  reset(); assert.equal((await submit({ sets: null, writtenPlates: null }, { confirmed: true })).status, 400);
  reset(); assert.equal((await submit({ itemKey: 'forged' }, { confirmed: true })).status, 400);
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('individual approval verifies only the selected row despite an incomplete sibling and locks that row', async () => {
  reset();
  const second = { ...row, rowId: '592a9ca8-471b-4429-941f-0715778af842', sets: null, writtenPlates: null, cardKey: '', itemKey: '' };
  record.rows.push(second);
  const response = await submit({}, { rows: [row, second], confirmed: true, rowIds: [row.rowId] });
  assert.equal(response.status, 200);
  assert.equal(record.status, 'review');
  assert.deepEqual(record.approvedRowIds, [row.rowId]);
  assert.equal(record.verified.length, 1);
  const edited = await submit({}, { version: 2, approve: false, rows: [{ ...row, writtenPlates: 99 }, second] });
  assert.equal(edited.status, 400);
  assert.equal(record.rows[0].writtenPlates, 5);
});

test('unchanged confirmed rows with nullable fields do not block a sibling approval', async () => {
  reset();
  const savedRow = { ...row, writtenPlates: null, size: null, specifications: null };
  const sibling = { ...row, rowId: '592a9ca8-471b-4429-941f-0715778af842' };
  record.rows = [savedRow, sibling]; record.approvedRowIds = [savedRow.rowId]; record.verified = [{ rowId: savedRow.rowId, candidate }];
  const response = await submit({}, { rows: [savedRow, sibling], confirmed: true });
  assert.equal(response.status, 200);
  assert.equal(record.rows[0].writtenPlates, null);
});
test('scoped approval preserves a saved sibling even when a browser carries a stale copy', async () => {
  reset();
  const sibling = { ...row, rowId: '592a9ca8-471b-4429-941f-0715778af842' };
  record.rows = [row, sibling]; record.approvedRowIds = [row.rowId]; record.verified = [{ rowId: row.rowId, candidate }];
  const response = await submit({}, { rows: [{ ...row, writtenPlates: 99 }, sibling], rowIds: [sibling.rowId], confirmed: true });
  assert.equal(response.status, 200);
  assert.equal(record.rows[0].writtenPlates, 5);
  assert.equal(record.verified.length, 2);
});
