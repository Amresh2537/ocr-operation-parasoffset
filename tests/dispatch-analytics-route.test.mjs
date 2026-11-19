import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('analytics endpoint scopes both count queries to selected buyers without loading entry documents', async () => {
  const calls = [];
  const services = {
    canAccessDispatch: async () => true,
    database: async () => ({ collection: () => ({ aggregate: (pipeline, options) => {
      calls.push({ pipeline, options });
      return { toArray: async () => pipeline.some(stage => stage.$project)
        ? [{ _id: 'REVIEW_REQUIRED', count: 9, held: 7, tallyMissing: 3, erpHeld: 4 }]
        : [{ _id: 'POSTED', count: 2 }, { _id: 'ALREADY_RECORDED', count: 3 }] };
    } }) }),
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  };
  const { GET } = await applicationModule('src/app/api/dispatch/analytics/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js']));
  const response = await GET(new Request('http://test/api/dispatch/analytics?party=VEE+PEE+CREATIONS+PVT+LTD&party=Other+buyer&from=2026-09-01&to=2026-09-30'));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.analytics.total, 9);
  assert.deepEqual(body.recorded, { posted: 2, alreadyRecorded: 3 });
  assert.equal(calls.length, 2);
  for (const { pipeline, options } of calls) {
    assert.deepEqual(pipeline[0].$match.$and.find(clause => clause.partyName), { partyName: { $in: ['VEE PEE CREATIONS PVT LTD', 'Other buyer'] } });
    assert.deepEqual(options.collation, { locale: 'en', numericOrdering: true });
    assert.ok(!pipeline.some(stage => stage.$lookup || stage.$skip || stage.$limit));
  }
});
