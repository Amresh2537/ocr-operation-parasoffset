import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAiDefaults, normalizeGroupAiConfig, validateGroupSuggestions } from '../src/lib/group-ai-policy.mjs';
import { runGroupAi } from '../src/lib/group-ai-service.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { ObjectId } from 'mongodb';
const row = { fileName: 'printing (6).pdf', sourceGroup: 'printing', sourceParty: 'Publisher', jobNumber: 1182, jobName: 'Clinical Cases', clientName: 'Publisher', processType: 'PRINTING', sourceMachineName: 'CD-6LX', quantity: 10, reference: 'PO 4400; Pages-296; TEXT', status: 'PENDING_REVIEW', reviewed: false };
const card = { cardKey: 'jc1182', jobCardNumber: 1182, jobNumber: '1182', jobName: 'Clinical Cases', clientName: 'Publisher', names: ['Clinical Cases'], references: [], status: 'Open', closed: false };
function context(changes = {}) {
  const rows = [{ ...row, ...changes }];
  return { rows, cards: [card], operations: [{ cardKey: card.cardKey, jobCardNumber: 1182, operationId: 10, operationName: 'PRINTING', component: 'TEXT', status: 'Pending', jobName: 'Clinical Cases' }], machines: [{ id: 7, name: 'CD-6LX' }, { id: 48, name: 'MANUAL LAMINATION' }], parties: ['Publisher'], rules: [], input: { rows: rows.map(item => ({ ...item })), cards: [card] }, model: 'mock' };
}
function response(confidence = 99) { return { jobCards: [{ cardKey: 'jc1182', confidence, reason: 'PDF number/name/client agree' }], operation: { cardKey: 'jc1182', operationId: 10, confidence, reason: 'PDF TEXT/Pages-296 hints agree' }, machine: { machineId: 7, sourceText: 'CD-6LX', confidence, reason: 'Exact ERP machine name' }, party: { partyName: 'Publisher', sourceText: 'Publisher', confidence, reason: 'Exact ERP party' }, rejection: { explanation: 'Quantity needs review', fix: 'Check fresh pending and explicitly confirm excess', confidence, reason: 'ERP quantity rejection code' }, summary: { text: 'Review mapping and pending quantity before group confirmation.', confidence, reason: 'Pending group needs reviewer action' } }; }

test('low confidence stays suggestions; high-confidence fields are cross-checked and remain unapproved', () => {
  const ctx = context();
  const before = JSON.stringify(ctx.rows);
  const low = validateGroupSuggestions(response(60), ctx);
  assert.deepEqual(low.autoSelection, {});
  assert.equal(low.jobCards[0].label, 'AI suggested');
  assert.equal(low.jobCards[0].confidence, 60);
  const high = validateGroupSuggestions(response(), ctx);
  assert.equal(high.autoSelection.jobCardNumber, 1182);
  assert.equal(high.autoSelection.selectedOperationId, 10);
  assert.equal(high.autoSelection.actualMachineId, 7);
  assert.equal(JSON.stringify(ctx.rows), before);
  assert.ok(saveBlock(ctx.rows[0]), 'A suggestion never approves a row');
});
test('AI confidence and trusted name rules cannot recommend a different explicit job number', () => {
  const ctx = context();
  const wrong = {...card,cardKey:'wrong-number',jobCardNumber:999,jobNumber:'999'};
  ctx.cards.push(wrong);
  ctx.operations.push({...ctx.operations[0],cardKey:wrong.cardKey,operationId:999});
  const raw=response(100);
  raw.jobCards=[{cardKey:wrong.cardKey,confidence:100,reason:'Exact title'},...raw.jobCards];
  raw.operation={cardKey:wrong.cardKey,operationId:999,confidence:100,reason:'Same operation'};
  const result=validateGroupSuggestions(raw,ctx);
  assert.deepEqual(result.jobCards.map(item=>item.jobCardNumber),[1182]);
  assert.equal(result.operation,null);
  ctx.cards=[wrong];
  ctx.rules=[{type:'job_name_to_jobcard',group:'printing',party:'publisher',pdf_text:'Clinical Cases',erp_target:'999',active:true,status:'trusted',confirmationCount:3,confirmationRows:['a','b','c']}];
  raw.jobCards=[];
  const missing=validateGroupSuggestions(raw,ctx);
  assert.deepEqual(missing.jobCards,[]);
  assert.deepEqual(missing.autoSelection,{});
  assert.ok(missing.hardStops.some(stop=>stop.includes('PDF Job No. not found')));
});

for (const [label, changes] of [['missing Job No', { jobNumber: null }], ['missing identity', { jobNumber: null, jobName: '' }], ['duplicate', { status: 'DUPLICATE', duplicateBlockedReason: 'Already entered' }], ['ambiguous', { operationAmbiguous: true }], ['uncertain', { status: 'VERIFICATION_REQUIRED', attemptId: 'intent' }], ['missing qty', { quantity: '?' }]]) test(`${label} hard stop survives 100% AI confidence`, () => {
  const ctx = context(changes);
  const result = validateGroupSuggestions(response(100), ctx);
  assert.deepEqual(result.autoSelection, {});
  assert.ok(result.hardStops.length);
  assert.ok(saveBlock(ctx.rows[0]));
});

test('ambiguous TEXT/COVER cannot be auto-selected; unsupported ERP IDs/party and manual lamination are discarded', () => {
  const ctx = context({ reference: 'PO 4400; Pages-296' });
  ctx.operations.push({ ...ctx.operations[0], operationId: 11, component: 'COVER' });
  const ambiguous = validateGroupSuggestions(response(100), ctx);
  assert.equal(ambiguous.operation.autoSelected, false);
  assert.deepEqual(ambiguous.autoSelection, {});
  const invalid = response(100); invalid.machine.machineId = 48; invalid.party.partyName = 'Invented party'; invalid.operation.operationId = 999; invalid.jobCards[0].cardKey = 'invented';
  const rejected = validateGroupSuggestions(invalid, context());
  assert.equal(rejected.machine, null); assert.equal(rejected.party, null); assert.equal(rejected.operation, null); assert.equal(rejected.jobCards.length, 0);
});

test('trusted scoped learned alias can prefill; untrusted or other-party rules cannot', () => {
  const ctx = context({ sourceMachineName: 'Press Six' });
  const rule = { type: 'machine_alias', group: 'printing', party: 'publisher', pdf_text: 'Press Six', erp_target: '7', active: true, status: 'trusted', confirmationCount: 3, confirmationRows: ['a', 'b', 'c'] };
  ctx.rules = [rule];
  const raw = response(20);
  assert.equal(validateGroupSuggestions(raw, ctx).autoSelection.actualMachineId, 7);
  ctx.rules = [{ ...rule, party: 'other' }];
  assert.equal(validateGroupSuggestions(raw, ctx).autoSelection.actualMachineId, undefined);
  ctx.rules = [{ ...rule, confirmationCount: 1, confirmationRows: ['a'], status: 'suggested' }];
  assert.equal(validateGroupSuggestions(raw, ctx).autoSelection.actualMachineId, undefined);
});

test('AI off skips generation and context reads; normal manual flow remains available', async () => {
  let called = 0;
  const db = memorySaveDb({});
  const result = await runGroupAi({ db, key: 'group', config: { ...groupAiDefaults, enabled: false }, loadContext: async () => { called++; throw Error('Must not load'); }, generate: async () => { called++; } });
  assert.equal(result.status, 'OFF'); assert.equal(called, 0);
  assert.equal(db.state.group_ai_daily_usage, undefined);
});

test('one group generation is cached; threshold/hard stops are rechecked without another paid call', async () => {
  const db = memorySaveDb({}); let calls = 0; const ctx = context();
  const deps = { db, key: 'group', loadContext: async () => ctx, generate: async () => { calls++; return response(); } };
  const first = await runGroupAi(deps);
  assert.equal(first.status, 'READY'); assert.equal(first.cached, false);
  const cached = await runGroupAi({ ...deps, config: { ...groupAiDefaults, threshold: 100 } });
  assert.equal(cached.cached, true); assert.deepEqual(cached.autoSelection, {}); assert.equal(calls, 1);
  ctx.rows[0].duplicateBlockedReason = 'Fresh duplicate';
  const blocked = await runGroupAi(deps);
  assert.deepEqual(blocked.autoSelection, {}); assert.equal(calls, 1);
});

test('daily limit and concurrent requests enforce group-wise cost control', async () => {
  const db = memorySaveDb({}); let calls = 0, complete;
  const deps = { db, key: 'group', config: { ...groupAiDefaults, dailyLimit: 1 }, loadContext: async () => context(), generate: async () => { calls++; return new Promise(resolve => { complete = resolve; }); } };
  const first = runGroupAi(deps);
  while (!complete) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal((await runGroupAi(deps)).status, 'BUSY');
  complete(response()); await first;
  assert.equal((await runGroupAi({ ...deps, key: 'other group' })).status, 'LIMIT');
  assert.equal(calls, 1);
});

test('provider failure is safe, no credentials are exposed/logged and no rows are changed', async () => {
  const ctx = context(); const db = memorySaveDb({ entries: ctx.rows }); const before = JSON.stringify(ctx.rows);
  let logs = 0; const original = console.error; console.error = () => logs++;
  try {
    const result = await runGroupAi({ db, key: 'group', loadContext: async () => ctx, generate: async () => { throw Object.assign(Error('sk-SECRET-API-KEY'), { config: { headers: { Authorization: 'sk-SECRET-API-KEY' } } }); } });
    assert.equal(result.status, 'UNAVAILABLE'); assert.ok(!JSON.stringify(result).includes('SECRET')); assert.equal(logs, 0); assert.equal(JSON.stringify(ctx.rows), before);
  } finally { console.error = original; }
});

let db, generated = 0;
const { POST } = await applicationModule('src/app/api/entries/groups/suggestions/route.js', {
  database: async () => db, requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
  requireAiConnection: async () => ({ provider: 'mock', model: 'mock', key: 'SECRET' }),
  pdfErpMasterRequest: async () => { throw Error('Mock boundary not called'); },
  loadGroupAiContext: async () => context(),
  generateGroupAi: async () => { generated++; return response(); },
}, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/ai-settings.js', 'src/lib/pdf-erp-cache.js', 'src/lib/group-ai-context.js', 'src/lib/group-ai-generation.js']));
test('suggestion API returns cached suggestions only; AI off works without provider/extraction calls', async () => {
  db = memorySaveDb({ app_settings: [{ _id: 'erp-group-ai', enabled: false }] }); generated = 0;
  const request = () => new Request('http://mock/suggestions', { method: 'POST', body: JSON.stringify({ key: 'group' }) });
  assert.equal((await (await POST(request())).json()).status, 'OFF'); assert.equal(generated, 0);
  db.state.app_settings[0].enabled = true;
  assert.equal((await (await POST(request())).json()).status, 'READY');
  assert.equal((await (await POST(request())).json()).cached, true);
  assert.equal(generated, 1);
  assert.equal(db.state.entries, undefined); assert.equal(db.state.production_save_queue, undefined);
});

test('unknown/closed operation and ambiguous financial year never auto-select', () => {
  for (const status of ['unknown', 'Closed', 'Completed']) {
    const ctx = context(); ctx.operations[0].status = status;
    assert.equal(validateGroupSuggestions(response(), ctx).autoSelection.selectedOperationId, undefined);
  }
  const ctx = context(); ctx.cards.push({ ...card, cardKey: 'previous-fy' });
  assert.deepEqual(validateGroupSuggestions(response(100), ctx).autoSelection, {});
});

test('stored-JSON context preserves PO/page/component hints and uses ERP GET only', async () => {
  const { erpGroupKey } = await import('../src/lib/erp-groups.mjs');
  const { loadGroupAiContext } = await applicationModule('src/lib/group-ai-context.js', {}, new Set());
  const stored = { ...row, _id:new ObjectId(), fileId:new ObjectId(), rawText: 'PO 4400; Pages-296; TEXT', submissionError: { reasonCode: 'qty_over_pending', validatorReason: 'PRIVATE SQL ERROR' } };
  const unrelated = { ...stored, _id:new ObjectId(), jobNumber:9999, rawText:'UNRELATED PRIVATE HISTORY' };
  const db = memorySaveDb({ entries: [stored,unrelated] }); const reads = [], databaseReads=[];
  const originalCollection=db.collection.bind(db);
  db.collection=name=>{const collection=originalCollection(name);const find=collection.find.bind(collection);collection.find=(query,options)=>{if(name==='entries')databaseReads.push({query,options});return find(query,options);};return collection;};
  const loaded = await loadGroupAiContext({ db, key: erpGroupKey(stored), model: 'mock', read: async path => {
    reads.push(path);
    if (path.includes('/machines')) return { code: 200, body: [{ id: 7, name: 'CD-6LX' }] };
    if (path.includes('/operations')) return { code: 200, body: [{ operationKey: 10, operationName: 'PRINTING', jobCardNumber: 1182, component: 'TEXT', status: 'Closed' }] };
    return { code: 200, body: [{ id: 1182, jobCardNumber: 1182, title: 'Clinical Cases', clientName: 'Publisher', status: 'Open', date: '2026-06-01' }] };
  } });
  assert.ok(loaded.input.rows[0].hints.includes('Pages-296'));
  assert.equal(loaded.rows.length,1);
  assert.ok(databaseReads[0].query.fileId.$in);
  assert.deepEqual(databaseReads[1].query._id.$in.map(String),[String(stored._id)]);
  assert.ok(!JSON.stringify(loaded.input).includes('UNRELATED PRIVATE HISTORY'));
  assert.equal(loaded.operations[0].status, 'Closed');
  assert.ok(reads.every(path => path === '/api/machines' || /^\/api\/(job-cards|schedule\/)/.test(path)));
  assert.ok(reads.includes('/api/machines'));
  assert.ok(!reads.includes('/api/schedule/machines'));
  assert.ok(!JSON.stringify(loaded.input).includes('PRIVATE SQL ERROR'));
  assert.equal(stored.status, 'PENDING_REVIEW');
  assert.ok(loaded.input.source.includes('No extraction'));
});
test('group context searches the source number despite stale JC readiness and keeps it ahead of twenty stronger names', async () => {
  const { erpGroupKey } = await import('../src/lib/erp-groups.mjs');
  const { loadGroupAiContext } = await applicationModule('src/lib/group-ai-context.js', {}, new Set());
  const stored={...row,jobNumber:110,autoReadiness:{suggestedJobCardNumber:999,suggestedJobCardKey:'999:2026-27:'}};
  const alternatives=Array.from({length:25},(_,index)=>({id:999+index,jobCardNumber:999+index,title:row.jobName,status:'Open'}));
  const exact={id:110,jobCardNumber:110,title:'Faint title',status:'Open'};
  const reads=[];
  const loaded=await loadGroupAiContext({db:memorySaveDb({entries:[stored]}),key:erpGroupKey(stored),model:'mock',read:async path=>{
    reads.push(path);
    if(path.includes('/machines')) return {code:200,body:[{id:7,name:'CD-6LX'}]};
    if(path.includes('/operations')) return {code:200,body:[]};
    return {code:200,body:path==='/api/job-cards'?[...alternatives,exact]:alternatives};
  }});
  assert.ok(reads.includes('/api/job-cards?search=110'));
  assert.ok(reads.includes('/api/job-cards'));
  assert.equal(loaded.cards.length,20);
  assert.equal(loaded.cards[0].jobCardNumber,110);
  assert.equal(loaded.input.cards[0].jobCardNumber,110);
  assert.ok(reads.some(path=>path.includes('/operations?') && path.includes('jobCardNumber=110')));
});

test('zero daily limit blocks generation and malformed budget settings cannot remove the limit', async () => {
  let calls = 0;
  const deps = { db: memorySaveDb({}), key: 'group', loadContext: async () => context(), generate: async () => { calls++; return response(); } };
  assert.equal((await runGroupAi({ ...deps, config: { ...groupAiDefaults, dailyLimit: 0 } })).status, 'LIMIT');
  assert.equal(calls, 0);
  assert.equal(normalizeGroupAiConfig({ dailyLimit: NaN }).dailyLimit, 20);
});

test('group generation sends stored text only and validates a bounded suggestions schema', async () => {
  let captured;
  const { generateGroupAi } = await applicationModule('src/lib/group-ai-generation.js', {
    generateExtractionJson: async input => { captured = input; return input.validate(response()); },
  }, new Set(['src/lib/ai-generation.js']));
  const result = await generateGroupAi({ provider: 'mock', model: 'mock', key: 'SECRET' }, { rows: [{ hints: 'PO 4400 Pages-296 TEXT' }] });
  assert.equal(captured.stage, 'erp_group_suggestions');
  assert.equal(captured.content.length, 1); assert.equal(captured.content[0].type, 'input_text');
  assert.ok(!captured.content[0].text.includes('SECRET'));
  assert.equal(captured.schema.additionalProperties, false);
  assert.equal(captured.schema.properties.jobCards.maxItems, 3);
  assert.equal(result.summary.confidence, 99);
});

let admin = false;
const settingsRoutes = await applicationModule('src/app/api/entries/groups/ai-settings/route.js', {
  database: async () => db,
  requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
  isErpAdminSession: () => admin,
}, new Set(['src/lib/mongodb.js', 'src/lib/erp.js']));
test('shared cost settings require admin, expose no key, and do not change extraction settings', async () => {
  db = memorySaveDb({ app_settings: [{ _id: 'erp-group-ai', enabled: true, key: 'SECRET' }, { _id: 'ai-connections', activeProvider: 'mock' }] });
  const input = { enabled: false, threshold: 99, dailyLimit: 2, cacheHours: 12 };
  const request = body => new Request('http://mock/settings', { method: 'POST', body: JSON.stringify(body) });
  admin = false;
  assert.equal((await settingsRoutes.POST(request(input))).status, 403);
  admin = true;
  assert.equal((await settingsRoutes.POST(request({ ...input, apiKey: 'SECRET' }))).status, 400);
  assert.equal((await settingsRoutes.POST(request(input))).status, 200);
  const publicState = await (await settingsRoutes.GET()).json();
  assert.equal(publicState.config.enabled, false);
  assert.ok(!JSON.stringify(publicState).includes('SECRET'));
  assert.equal(db.state.app_settings.find(item => item._id === 'ai-connections').activeProvider, 'mock');
});
