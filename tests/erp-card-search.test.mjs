import test from 'node:test';
import assert from 'node:assert/strict';
import { searchErpJobCards } from '../src/lib/erp-card-search.mjs';

const inventory = [
  { id: 'new1205', jobCardNumber: 1205, financialYear: '2026-27', clientName: 'Innovative Print', title: 'Book Signature 6', status: 'Open' },
  { id: 'old1205', jobCardNumber: 1205, financialYear: '2025-26', clientName: 'Innovative Print', title: 'Old Edition', status: 'Closed' },
  { id: 'other', jobCardNumber: 1315, financialYear: '2026-27', clientName: 'Other Party', title: 'Greenlam' },
];
const source = { jobNumber: 118, jobName: 'Unclear handwritten name', clientName: 'PDF party' };

test('typed JC search returns both FYs despite conflicting PDF evidence and never changes the PDF identity', async () => {
  const calls = [];
  const read = async path => { calls.push(path); return { code: 200, body: [...inventory, inventory[0]] }; };
  for (const query of ['1205', 'JC 1205', '001205']) {
    const result = await searchErpJobCards(query, source, read);
    assert.equal(result.cards.length, 2);
    assert.equal(result.total, 2);
    assert.ok(result.cards.every(card => card.jobCardNumber === 1205 && card.idMatch === false));
    assert.equal(result.cards.filter(card => card.closed).length, 1);
  }
  assert.equal(source.jobNumber, 118);
  assert.ok(calls.every(path => !path.includes('status=') && !path.includes('fyStart')));
});

test('job title and party text are searched in ERP, with inventory fallback for missed titles', async () => {
  for (const query of ['Innovative', 'Book Signature']) {
    const calls = [];
    const result = await searchErpJobCards(query, {}, async path => {
      calls.push(path); return { code: 200, body: path === '/api/job-cards' ? inventory : [] };
    });
    assert.equal(new URL(calls[0], 'http://erp').searchParams.get('search'), query);
    assert.equal(calls[1], '/api/job-cards');
    assert.ok(result.cards.length > 0);
    assert.ok(result.cards.every(card => card.jobCardNumber === 1205));
  }
});

test('empty and unmatched searches do not invent cards; ERP failures remain errors', async () => {
  let calls = 0;
  const read = async () => { calls++; return { code: 200, body: inventory }; };
  assert.deepEqual(await searchErpJobCards('   ', {}, read), { cards: [], total: 0 });
  assert.equal(calls, 0);
  assert.deepEqual(await searchErpJobCards('Not Present', {}, read), { cards: [], total: 0 });
  await assert.rejects(searchErpJobCards('1205', {}, async () => ({ code: 401, body: [] })), /HTTP 401/);
});

test('manual number search verifies the exact job when ERP only returns partial matches', async () => {
  const calls = [];
  const exact = { id: 'exact', jobCardNumber: 42, jobNumber: 1205, title: 'Other title' };
  const partial = { id: 'partial', jobCardNumber: 12050, title: 'Partial result' };
  const result = await searchErpJobCards('JC-001205', source, async path => {
    calls.push(path);
    return { code: 200, body: path === '/api/job-cards' ? [exact, partial] : [partial] };
  });
  assert.equal(new URL(calls[0], 'http://erp').searchParams.get('search'), '1205');
  assert.ok(calls.includes('/api/job-cards'));
  assert.equal(result.cards[0].jobCardNumber, 42);
  assert.equal(result.total, 2);
});
