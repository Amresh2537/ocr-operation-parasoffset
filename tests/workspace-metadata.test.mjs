import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { loadWorkspaceWithSummary, mergeWorkspaceSnapshot, workspaceUrlForView } from '../src/lib/workspace-refresh.mjs';

test('By group loads metadata without reading entries, history, token budget or reconciling writes', async () => {
  const file = { _id: new ObjectId(), name: 'Latest PDF', status: 'EXTRACTING', updatedAt: new Date(0), entryCount: 25 };
  const memory = memorySaveDb({ files: [file], app_settings: [], pdf_automation_sources: [{ _id: 'saved-folder' }] });
  const connections = [], collections = [];
  const db = { collection(name) {
    collections.push(name);
    assert.ok(['files', 'app_settings', 'pdf_automation_sources'].includes(name), `Metadata must not use ${name}`);
    return memory.collection(name);
  } };
  let aiOptions;
  const services = {
    database: async options => { connections.push(options); return db; },
    erpSession: async () => ({ user: { userId: 1 } }),
    isErpAdminSession: async () => false, isErpAdminConfigured: () => true,
    hasGoogleOAuthSession: async () => true, publicConfig: () => ({ mongodb: true }),
    getAiPublicState: async options => { aiOptions = options; return { enabled: true, model: 'test' }; },
    getWorkspaceSkills: async ({ signal }) => { assert.ok(signal instanceof AbortSignal); return { matchingInstructions: 'Preserved matching rules' }; },
    recoverStaleExtractions: () => { throw Error('Metadata must not write'); },
    MAX_EXTRACTION_ATTEMPTS: 3, EXTRACTION_STALE_AFTER_MS: 900000,
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  };
  const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/google-oauth.js', 'src/lib/config.js', 'src/lib/ai-settings.js', 'src/lib/workspace-skills.js', 'src/lib/extraction-policy.js', 'src/lib/http.js']);
  const { GET } = await applicationModule('src/app/api/imports/route.js', services, overrides);
  const response = await GET(new Request('http://local/api/imports?entries=metadata'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Workspace-Loader'), 'metadata-v2');
  assert.match(response.headers.get('Server-Timing'), /total;dur=/);
  const body = await response.json();
  assert.equal(body.files[0].id, String(file._id));
  assert.equal(body.stats.extracting, 1);
  assert.equal(body.skills.matchingInstructions, 'Preserved matching rules');
  assert.deepEqual(body.configured.driveFolders, ['saved-folder']);
  assert.equal(body.entries, undefined, 'A metadata read does not claim an empty workspace');
  assert.equal(body.entryStats, undefined, 'Do not invent zero production totals');
  assert.equal(aiOptions.queueOnly, true);
  assert.ok(aiOptions.signal instanceof AbortSignal);
  assert.deepEqual(connections, [{ ensureIndexes: false, interactive: true }]);
  assert.ok(!collections.includes('entries'));
});

test('metadata first load issues one request, and warm navigation never inherits the full-history URL', async () => {
  const calls = [];
  const result = { files: [{ id: 'latest' }], stats: {} };
  const url = workspaceUrlForView('by-group', true);
  const response = await loadWorkspaceWithSummary(async path => { calls.push(path); return result; }, () => { throw Error('No duplicate startup summary'); }, url);
  assert.equal(response, result);
  assert.deepEqual(calls, ['/api/imports?entries=metadata']);
  const existing = { entries: [{ id: 'saved', status: 'SAVED' }], entryStats: { review: 5 }, skills: { readingInstructions: 'Reviewed instructions' } };
  const merged = mergeWorkspaceSnapshot(existing, result, url);
  assert.equal(merged.entries, existing.entries);
  assert.equal(merged.entryStats, existing.entryStats);
  assert.equal(merged.skills, existing.skills);
});
