import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { plateCandidates } from '../src/lib/plate-rules.mjs';

const { verifyPlateSelection } = await applicationModule('src/lib/plate-erp.js', { erpRequest: async () => { throw Error('Use test transport'); } }, new Set(['src/lib/erp.js']));
const card = { id: 42, jobCardNumber: 1226, financialYear: '2026-27', status: 'Artwork', jobNames: [{ name: 'Front Cover' }] };
const approved = plateCandidates([card], { jobDescription: 'Front Cover' })[0];
const row = { jobDescription: 'Front Cover', cardKey: approved.cardKey, itemKey: 'fms:17' };

test('plate save verifies the approved internal card even when upstream search omits it', async () => {
  const paths = [];
  const result = await verifyPlateSelection(row, approved, async (_method, path) => {
    paths.push(path);
    if (path.includes('?search=')) return { code: 200, body: [{ ...card, id: 99, jobCardNumber: 12260 }] };
    if (path === '/api/job-cards') return { code: 200, body: [card] };
    return { code: 200, body: { jobCardId: 42, jobNames: [{ name: 'Front Cover', fmsEntryId: 17 }] } };
  });
  assert.equal(result.cardId, '42');
  assert.deepEqual(paths, ['/api/job-cards?search=1226', '/api/job-cards', '/api/job-cards/42/job-names']);
});

test('fallback does not authorize a closed card or accept a failed catalogue read', async () => {
  for (const catalogue of [{ code: 200, body: [{ ...card, status: 'Closed' }] }, { code: 503, body: null }]) {
    await assert.rejects(verifyPlateSelection(row, approved, async (_method, path) => {
      if (path.includes('?search=')) return { code: 200, body: [] };
      if (path === '/api/job-cards') return catalogue;
      return { code: 200, body: { jobCardId: 42, jobNames: [{ name: 'Front Cover', fmsEntryId: 17 }] } };
    }), /closed|verified/i);
  }
});
