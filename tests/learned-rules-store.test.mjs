import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
let records = new Map();
const collection = {
  findOne: async ({ _id }) => records.get(_id),
  updateOne: async (filter, update, options = {}) => {
    const current = records.get(filter._id);
    if (current && ('revision' in filter) && (typeof filter.revision === 'object' ? current.revision !== undefined : current.revision !== filter.revision)) return { matchedCount: 0 };
    if (current && update.$inc) current.revision = (current.revision || 0) + update.$inc.revision;
    records.set(filter._id, { ...current, _id: filter._id, ...(!current ? update.$setOnInsert : {}), ...update.$set });
    return { matchedCount: current ? 1 : 0, upsertedCount: !current && options.upsert ? 1 : 0 };
  },
  deleteOne: async ({ _id }) => records.delete(_id),
  find: () => ({ sort() { return this; }, limit() { return this; }, toArray: async () => [...records.values()] }),
};
const db = { collection: name => { assert.equal(name, 'learned_rules'); return collection; } };
const services = { database: async () => db, requireErpSession: async () => ({ user: { userId: 'reviewer' } }), errorResponse: error => Response.json({ error: error.message }, { status: 400 }) };
const { confirmReviewerCorrections } = await applicationModule('src/lib/learned-rules-store.js', services, new Set(['src/lib/mongodb.js']));
const { GET, PATCH } = await applicationModule('src/app/api/learned-rules/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
const entry = { fileName: 'printing new.pdf', clientName: 'ABC', jobName: 'Book', sourceMachineName: 'Press', processType: 'Print' };
const candidate = { operationName: 'PRINTING', actualMachineId: 4, jobCardNumber: 21 };
const confirm = rowId => confirmReviewerCorrections({ entry, candidate, selectedCard: { clientName: 'ABC Ltd' }, session: { user: { userId: 'reviewer' } }, rowId });
const change = (id, action, extra = {}) => PATCH(new Request('http://mock/rules', { method: 'PATCH', body: JSON.stringify({ id, action, ...extra }) }));

test('all four corrections accumulate reviewer confirmations even when prior suggestions agree', async () => {
  records = new Map();
  await confirm('r1'); await confirm('r1');
  assert.equal(records.size, 4);
  assert.ok([...records.values()].every(r => r.confirmationCount === 1 && r.status === 'suggested'));
  await confirm('r2'); await confirm('r3');
  for (const rule of records.values()) {
    assert.equal(rule.confirmationCount, 3); assert.equal(rule.status, 'trusted');
    assert.equal(rule.group, 'printing'); assert.equal(rule.party, 'abc');
    assert.equal(rule.lastConfirmedBy, 'reviewer'); assert.ok(rule.lastConfirmedAt);
    assert.equal(rule.sourceFile, 'printing new.pdf');
  }
});

test('list/edit/disable/enable/delete retain scope and edited targets require new confirmations', async () => {
  records = new Map(); await confirm('r1');
  const rules = (await (await GET()).json()).rules;
  assert.equal(rules.find(r => r.type === 'party_alias').erp_target, 'ABC Ltd');
  assert.equal(rules.find(r => r.type === 'party_alias').party, 'abc');
  const id = rules.find(r => r.type === 'operation_alias').id;
  assert.equal((await change(id, 'edit', { erp_target: 'VARNISH' })).status, 200);
  assert.equal(records.get(id).confirmationCount, 0);
  assert.equal(records.get(id).status, 'suggested');
  assert.equal(records.get(id).party, 'abc');
  await change(id, 'disable'); await confirm('r2'); assert.equal(records.get(id).active, false);
  await change(id, 'enable'); assert.equal(records.get(id).active, true);
  await change(id, 'delete'); assert.equal(records.has(id), false);
  assert.equal((await change(id, 'disable')).status, 404);
});

test('simultaneous distinct confirmations retain all counts', async () => {
  records = new Map(); await confirm('r1');
  await Promise.all([confirm('r2'), confirm('r3')]);
  assert.ok([...records.values()].every(rule => rule.confirmationCount === 3 && rule.status === 'trusted'));
});
