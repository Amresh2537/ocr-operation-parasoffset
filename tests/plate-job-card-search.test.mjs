import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const inventory = [{ id: 42, jobCardNumber: 1205, jobNumber: 9876, financialYear: '2026-27', title: 'Manual book', clientName: 'Printer' }];
let denied = false;
const calls = [];
const { GET } = await applicationModule('src/app/api/plates/job-cards/route.js', {
  requireErpSession: async () => { if (denied) throw Object.assign(new Error('Login required'), { status: 401 }); },
  pdfErpMasterRequest: async path => {
    calls.push(path);
    if (path === '/api/job-cards/42/job-names') return { code: 200, body: { jobCardId: 42, jobNames: [{ name: 'Cover', fmsEntryId: 17, jobNo: 9876 }] } };
    return { code: 200, body: inventory };
  },
}, new Set(['src/lib/erp.js', 'src/lib/pdf-erp-cache.js']));
const open = query => GET(new Request(`http://local/api/plates/job-cards?${query}`));

test('plate dropdown lists ERP inventory without AI or register evidence, and searches numbers/names', async () => {
  for (const query of ['', 'search=JC001205', 'search=009876', 'search=Manual']) {
    calls.length = 0;
    const response = await open(query), body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.cards[0].jobCardNumber, 1205);
    assert.equal(body.total, 1);
    assert.ok(!body.cards[0].raw);
    assert.ok(!calls.some(path => path.endsWith('/job-names')), 'Item reads wait until selection');
  }
});

test('manual selection loads exact ERP items and rejects invented card keys', async () => {
  const { cards } = await (await open('')).json();
  const body = await (await open(new URLSearchParams({ cardKey: cards[0].cardKey }))).json();
  assert.equal(body.card.cardId, '42');
  assert.equal(body.card.items[0].key, 'fms:17');
  assert.equal(body.card.items[0].name, 'Cover');
  assert.equal((await open('cardKey=invented')).status, 400);
});

test('plate manual lookup requires authentication', async () => {
  denied = true; calls.length = 0;
  try { assert.equal((await open('')).status, 401); assert.equal(calls.length, 0); }
  finally { denied = false; }
});
