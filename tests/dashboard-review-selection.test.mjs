import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc'); await loadBindings();
let active;
globalThis.__dashboardSelectionHooks = {
 pathname: () => active.pathname,
 useState: initial => active.useState(initial), useRef: initial => active.useRef(initial), useEffect: (callback, deps) => active.useEffect(callback, deps), useCallback: fn => fn,
};
let source = readFileSync(new URL('src/components/Dashboard.js', root), 'utf8')
 .replace('import { useCallback, useEffect, useRef, useState } from "react";', 'const { useCallback, useEffect, useRef, useState } = globalThis.__dashboardSelectionHooks;')
 .replace('import { useRouter, usePathname } from "next/navigation";', 'const useRouter = () => ({}), usePathname = () => globalThis.__dashboardSelectionHooks.pathname();')
 .replace(/import (\w+) from ["'](?:@\/components\/[^"']+|next\/image)["'];/g, (_, name) => `const ${name} = '${name}';`)
 .replace(/from (["'])(@\/[^"']+)\1/g, (_, quote, path) => {
  let url = new URL(`src/${path.slice(2)}`, root);
  if (!existsSync(url)) url = new URL(`${url.href}.js`);
  return `from '${url.href}'`;
 });
const transformed = await transform(source, { filename: 'Dashboard.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
const originalFetch = globalThis.fetch; after(() => { globalThis.fetch = originalFetch; delete globalThis.__dashboardSelectionHooks; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const cards = [{ cardKey: 'jc60', jobCardNumber: 60, jobName: 'Smart Scholars', clientName: 'Publisher' }, { cardKey: 'jc61', jobCardNumber: 61, jobName: 'Other Book' }];
const row = { id: 'row', fileName: 'binding (4).pdf', page: 1, jobName: 'Smart Scholars', jobNumber: 60, quantity: 10, processType: 'FOLDING', sourceMachineName: 'FOLDING', workDate: '2026-09-28', rawText: 'Smart Scholars', status: 'PENDING_REVIEW' };
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(pathname = '/pdf/by-group') {
 const state = [], refs = [], effects = []; let index = 0, refIndex = 0;
 const context = {
  pathname, useEffect(callback, deps) { effects.push({ callback, deps }); },
  useState(initial) { const key = index++; if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; },
  useRef(initial) { const key = refIndex++; return refs[key] ||= { current: initial }; },
 };
 return { state, effects, render() { active = context; index = 0; refIndex = 0; effects.length = 0; return Dashboard({ session: { admin: false } }); } };
}
const button = (h, label) => nodes(h.render()).find(node => node.type === 'button' && text(node) === label);

test('highest percentage is selected on opening, loads its options and never saves automatically', async () => {
 const h = harness();
 const top = { cardKey:'jc352', jobCardNumber:352, jobName:'My First Library', score:.65 };
 const lower = { cardKey:'jc1035', jobCardNumber:1035, jobName:'My First Book', score:.58 };
 const requests=[];
 globalThis.fetch = async (url, options) => {
  requests.push({url,method:options?.method || 'GET'});
  if(url.startsWith('/api/erp/job-cards?')) return Response.json({cards:[lower,top],suggestedJobCardKey:lower.cardKey,suggestedJobCardNumber:1035,jobNameMatchScore:58,autoSelected:false});
  if(url.includes('/352/options')) return Response.json({card:top,operations:[{operationId:3520,operationName:'FOLDING',machineId:7}],machines:[{id:7,name:'FOLDING'}]});
  return Response.json({machines:[{id:7,name:'FOLDING'}]});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview({...row,jobNumber:null,jobName:'My First Library'});
 await flush(); await flush();
 const tree=h.render();
 assert.equal(nodes(tree).find(node=>node.type==='ErpJobCardSelect').props.value,top.cardKey);
 assert.ok(nodes(tree).some(node=>node.type==='option' && node.props.value===3520));
 assert.ok(text(tree).includes('JC 352 selected by default · 65% text match'));
 assert.ok(!text(tree).includes('recommends JC 1035'));
 assert.ok(requests.some(request=>request.url.includes('/352/options')));
 assert.ok(requests.every(request=>request.method==='GET'));
 assert.ok(!requests.some(request=>/\/review|\/save/.test(request.url)));
});

async function open(h, sourceRow = row, operationOverrides = {}) {
 globalThis.fetch = async url => Response.json(url.startsWith('/api/erp/job-cards?') ? { cards, suggestedJobCardKey: 'jc60', jobNameMatchScore: 95, autoSelected: true } : url === '/api/erp/machines' ? { machines: [{ id: 7, name: 'FOLDING' }] } : { card: cards[url.includes('/61/') ? 1 : 0], operations: [{ operationId: url.includes('/61/') ? 4000 : 3183, operationName: 'FOLDING', pendingQty: 100, ...operationOverrides }], machines: [{ id: 7, name: 'FOLDING' }] });
 const groups = nodes(h.render()).find(node => node.type === 'ErpGroups');
 groups.props.onReview(sourceRow); await flush(); await flush();
}

test('unit mismatch is visible beside the ERP quantity and editing the count preserves PDF units', async () => {
 const h = harness();
 await open(h, { ...row, quantity: 120, unit: 'books', processType: 'THREAD SEWING', rawText: 'Row: totalbook=120, totalSection=1440' }, { operationName: 'SEWING', unit: 'sheets' });
 nodes(h.render()).find(node => node.type === 'ErpJobCardSelect').props.onChange({ target: { value: 'jc60' } });
 await flush();
 nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.type === 'option' && child.props.value === 3183)).props.onChange({ target: { value: '3183' } });
 const notice = () => nodes(h.render()).find(node => node.type === 'p' && node.props.role === 'status' && text(node).includes('PDF unit'));
 assert.match(text(notice()), /PDF unit “books”.*ERP unit “sheets”/);
 assert.match(text(notice()), /120 sheets/);
 const quantityInput = () => nodes(nodes(h.render()).find(node => node.type === 'label' && text(node).startsWith('Completed Qty (sheets)'))).find(node => node.type === 'input');
 const unitInput = () => nodes(nodes(h.render()).find(node => node.type === 'label' && text(node).startsWith('PDF unit'))).find(node => node.type === 'input');
 assert.equal(quantityInput().props.value, 120);
 assert.equal(unitInput().props.value, 'books');
 quantityInput().props.onChange({ target: { value: '1440' } });
 assert.match(text(notice()), /1440 sheets/);
 assert.equal(unitInput().props.value, 'books');
});
for (const way of ['card', 'dropdown']) test(`${way} can change the default Job Card selection`, async () => {
 const h = harness(); await open(h);
 const jcDropdown = () => nodes(h.render()).find(node => node.type === 'ErpJobCardSelect');
 assert.equal(jcDropdown().props.value, 'jc60');
 assert.ok(!nodes(jcDropdown()).some(node => node.type === 'option' && node.props.value === '__suggested__'));
 assert.ok(nodes(h.render()).some(node => node.type === 'option' && node.props.value === 3183));
 if (way === 'card') nodes(h.render()).find(node => node.type === 'button' && text(node).includes('JC 61')).props.onClick();
 else jcDropdown().props.onChange({ target: { value: 'jc61' } });
 assert.equal(jcDropdown().props.value, 'jc61');
 await flush();
 assert.ok(nodes(h.render()).some(node => node.type === 'button' && text(node).includes('JC 61') && text(node).includes('Selected')));
 assert.ok(nodes(h.render()).some(node => node.type === 'option' && node.props.value === 4000));
});
test('changing JC clears old operation immediately and ignores a late old-card response', async () => {
 const h = harness(); await open(h);
 let resolveOld;
 globalThis.fetch = url => url.includes('/60/') ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve(Response.json({ card: cards[1], operations: [{ operationId: 4000, operationName: 'UNRELATED' }], machines: [] }));
 const dropdown = () => nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === 'jc60'));
 dropdown().props.onChange({ target: { value: 'jc60' } });
 dropdown().props.onChange({ target: { value: 'jc61' } });
 assert.equal(nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => text(child) === 'Select exact operation')).props.value, '');
 await flush();
 resolveOld(Response.json({ card: cards[0], operations: [{ operationId: 3183, operationName: 'FOLDING' }], machines: [{ id: 7, name: 'FOLDING' }] }));
 await flush();
 assert.equal(dropdown().props.value, 'jc61');
 assert.ok(!nodes(h.render()).some(node => node.type === 'option' && Number(node.props.value) === 3183));
 await button(h, 'Confirm ERP mapping').props.onClick();
 assert.ok(nodes(h.render()).some(node => node.props?.role === 'alert' && text(node) === 'Select ERP operation.'));
});
test('opening an unreviewed row clears historical name-based mapping before lookup finishes', async () => {
 const h=harness();h.render();
 h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 let finishSearch;
 globalThis.fetch=async url=>url.includes('/machines')?Response.json({machines:[]}):new Promise(resolve=>{finishSearch=resolve;});
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview({...row,jobNumber:1259,jobCardNumber:1269,jobCardKey:'old1269',selectedOperationId:18587,autoReadiness:{version:13,matchedBy:'job-name',suggestedJobCardNumber:1269}});
 const chips=nodes(h.render()).find(node=>node.props?.['aria-label']==='Mapping checks');
 assert.ok(text(chips).includes('Job Card: missing'));
 assert.ok(text(chips).includes('Operation: missing'));
 assert.ok(!text(chips).includes('1269'));
 await flush();
 finishSearch(Response.json({cards:[],suggestedJobCardKey:null}));
 await flush();
});
test('review keeps JC 1075 visible and searches the source party instead of silently applying a learned alias', async () => {
 const h=harness();let search;
 const previous={...cards[0],cardKey:'jc1075',jobCardNumber:1075,jobName:'Om Book Board Book 4 kind',previousSuggestion:true,score:.5};
 globalThis.fetch=async url=>{
  if(url.startsWith('/api/erp/job-cards?')){
   search=new URL(url,'http://mock').searchParams;
   return Response.json({cards:[previous],suggestedJobCardKey:previous.cardKey,suggestedJobCardNumber:1075,jobNameMatchScore:50,autoSelected:false});
  }
  if(url.includes('/1075/options')) return Response.json({card:previous,operations:[{operationId:10750,operationName:'FOLDING'}],machines:[{id:7,name:'FOLDING'}]});
  return Response.json({machines:[]});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview({...row,jobNumber:null,clientName:'Penguine',jobName:'Om Book Board Book 4 kind',jobNameSearch:'Om Book Board Book 4 kind',autoReadiness:{suggestedJobCardNumber:1075,suggestedJobCardKey:'jc1075'},learnedRuleSuggestions:{partyName:'ACADEMIC (INDIA) PUBLISHERS'}});
 await flush();await flush();
 assert.equal(search.get('clientName'),'Penguine');
 assert.equal(search.get('previousJobCardNumber'),'1075');
 assert.equal(search.get('previousJobCardKey'),'jc1075');
 const tree=h.render();
 assert.ok(text(tree).includes('Previously suggested: JC 1075'));
 assert.ok(nodes(tree).some(node=>node.type==='button'&&text(node).includes('JC 1075')));
 assert.ok(nodes(tree).some(node=>node.type==='option'&&node.props.value==='jc1075'));
 const chips=nodes(tree).find(node=>node.props?.['aria-label']==='Mapping checks');
 assert.ok(text(chips).includes('Job Card: 1075'));
 assert.ok(!text(chips).includes('suggested, confirm'));
 assert.equal(nodes(tree).find(node => node.type === 'ErpJobCardSelect').props.value, 'jc1075');
 const previousButton=nodes(tree).find(node=>node.type==='button'&&text(node).includes('JC 1075'));
 previousButton.props.onClick();
 assert.equal(nodes(h.render()).find(node=>(node.type==='select'||node.type==='ErpJobCardSelect')&&nodes(node).some(child=>child.props?.value==='jc1075')).props.value,'jc1075');
 await flush();
 assert.ok(nodes(h.render()).some(node=>node.type==='option'&&node.props.value===10750));
});
test('top group match becomes selected after fresh lookup even when its runner-up is close', async () => {
 const h = harness(); h.render();
 h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true } };
 const candidate = { cardKey: '1204:2026-27', jobCardNumber: 1204, jobName: 'Snacktime Red Patta', score: .75, previousSuggestion: true };
 const calls = []; let finishSearch;
 globalThis.fetch = async url => {
  calls.push(url);
  if (url.startsWith('/api/erp/job-cards?')) return new Promise(resolve => { finishSearch = resolve; });
  if (url.includes('/1204/options')) return Response.json({ card: candidate, operations: [], machines: [] });
  return Response.json({ machines: [] });
 };
 nodes(h.render()).find(node => node.type === 'ErpGroups').props.onReview({ ...row, jobNumber: null, jobName: 'Snacktime Red Patta', autoReadiness: { suggestedJobCardNumber: 1204, suggestedJobCardKey: candidate.cardKey } });
 const dropdown = () => nodes(h.render()).find(node => node.type === 'ErpJobCardSelect');
 assert.equal(dropdown().props.value, '__suggested__');
 assert.ok(text(dropdown()).includes('JC 1204 · Suggested'));
 assert.ok(text(nodes(h.render()).find(node => node.props?.['aria-label'] === 'Mapping checks')).includes('Job Card: 1204 · suggested, confirm'));
 await button(h, 'Confirm ERP mapping').props.onClick();
 assert.ok(nodes(h.render()).some(node => node.props?.role === 'alert' && text(node).includes('Select an ERP Job Card')));
 await flush();
 finishSearch(Response.json({ cards: [candidate, { ...candidate, cardKey: '1205:2026-27', jobCardNumber: 1205, score: .74 }], suggestedJobCardKey: candidate.cardKey, jobNameMatchScore: 75, autoSelected: false }));
 await flush(); await flush();
 assert.equal(dropdown().props.value, candidate.cardKey);
 assert.ok(calls.some(url => url.includes('/1204/options')));
 dropdown().props.onChange({ target: { value: candidate.cardKey } });
 await flush();
 const confirmed = nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === candidate.cardKey));
 assert.equal(confirmed.props.value, candidate.cardKey);
 assert.ok(!nodes(h.render()).some(node => node.type === 'option' && node.props.value === '__suggested__'));
 assert.ok(!calls.some(url => /\/review|\/save/.test(url)), 'Displaying and selecting a suggestion never saves the row');
});
test('correcting a printed Job No requires a fresh confirmation and explanation', async () => {
 const h=harness();await open(h,{...row,jobNumber:1417,rawText:'Job No - 1417'});
 const numberInput=()=>nodes(nodes(h.render()).find(node=>node.type==='label'&&text(node).startsWith('PDF Job No.'))).find(node=>node.type==='input');
 numberInput().props.onChange({target:{value:'1754'}});
 const correction=()=>nodes(nodes(h.render()).find(node=>node.type==='label'&&text(node).includes('I confirm Job No. 1417'))).find(node=>node.type==='input');
 assert.equal(correction().props.checked,false);
 const note=nodes(nodes(h.render()).find(node=>node.type==='label'&&text(node).startsWith('Source verification note'))).find(node=>node.type==='textarea');
 assert.equal(note.props.value,'');
 correction().props.onChange({target:{checked:true}});assert.equal(correction().props.checked,true);
 numberInput().props.onChange({target:{value:'1755'}});assert.equal(correction().props.checked,false);
 numberInput().props.onChange({target:{value:'1754'}});assert.equal(correction().props.checked,false);
});
test('confirmed correction is submitted with the corrected number and reviewer explanation', async () => {
 const h=harness();h.render();h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 await open(h,{...row,jobNumber:1417,rawText:'Job No - 1417'});
 const labelInput=label=>nodes(nodes(h.render()).find(node=>node.type==='label'&&text(node).startsWith(label))).find(node=>node.type==='input'||node.type==='textarea');
 labelInput('PDF Job No.').props.onChange({target:{value:'60'}});
 const combo=()=>nodes(h.render()).find(node=>node.type==='ErpJobCardSelect');
 await combo().props.onSearch('60');combo().props.onChange({target:{value:'jc60'}});await flush();
 nodes(h.render()).find(node=>node.type==='select'&&nodes(node).some(child=>child.type==='option'&&child.props.value===3183)).props.onChange({target:{value:'3183'}});
 nodes(h.render()).find(node=>node.type==='select'&&nodes(node).some(child=>text(child)==='Select machine used')).props.onChange({target:{value:'7'}});
 labelInput('Source verification note').props.onChange({target:{value:'PDF has wrong number 1417; verified correct job is 60.'}});
 const submissions=[];const reads=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{if(url.endsWith('/review')){submissions.push(JSON.parse(options.body));return Response.json({message:'Matched'});}return reads(url,options);};
 await button(h,'Confirm ERP mapping').props.onClick();assert.equal(submissions.length,0);
 assert.match(text(h.render()),/Confirm the Job No. correction/);
 nodes(nodes(h.render()).find(node=>node.type==='label'&&text(node).includes('I confirm Job No. 1417'))).find(node=>node.type==='input').props.onChange({target:{checked:true}});
 await button(h,'Confirm ERP mapping').props.onClick();
 assert.equal(submissions.length,1);assert.equal(submissions[0].jobNumber,60);
 assert.equal(submissions[0].jobNumberCorrectionConfirmedFor,60);assert.match(submissions[0].reviewNote,/wrong number 1417/);
 assert.equal(submissions[0].jobCardNumber,60);assert.equal(submissions[0].selectedOperationId,3183);
});
test('editing PDF Job No invalidates the mapping and ignores a late old operation response', async () => {
 const h=harness();await open(h);
 let resolveOptions;
 globalThis.fetch=()=>new Promise(resolve=>{resolveOptions=resolve;});
 nodes(h.render()).find(node=>(node.type==='select'||node.type==='ErpJobCardSelect')&&nodes(node).some(child=>child.props?.value==='jc60')).props.onChange({target:{value:'jc60'}});
 await flush();
 const label=nodes(h.render()).find(node=>node.type==='label'&&text(node).startsWith('PDF Job No.'));
 nodes(label).find(node=>node.type==='input').props.onChange({target:{value:'1259'}});
 resolveOptions(Response.json({card:cards[0],operations:[{operationId:3183,operationName:'FOLDING'}],machines:[]}));
 await flush();
 const chips=nodes(h.render()).find(node=>node.props?.['aria-label']==='Mapping checks');
 assert.ok(text(chips).includes('Job Card: missing'));
 assert.ok(text(chips).includes('Operation: missing'));
 assert.ok(!nodes(h.render()).some(node=>node.type==='option'&&Number(node.props.value)===3183));
 assert.ok(text(h.render()).includes('Source changed. Find Job Card again'));
});
test('reopening a corrected 1118 row searches 1118 without reverting to the original OCR 118', async () => {
 const h = harness(); await open(h);
 const searches = [];
 globalThis.fetch = async url => {
  if (url.startsWith('/api/erp/job-cards?')) searches.push(new URL(url, 'http://mock').searchParams.get('search'));
  return Response.json(url.includes('/machines') ? { machines: [] } : { cards: [] });
 };
 nodes(h.render()).find(node => node.type === 'ErpGroups').props.onReview({ ...row, jobNumber: 1118, localJobNumber: 1118,
  jobName: 'Lacoppera Primer Bottle Box', rawText: 'Header: CD-102-4 | Section: Lacoppera Job No - 118 | Row: 2650 x 4 Colour' });
 const label = nodes(h.render()).find(node => node.type === 'label' && text(node).startsWith('PDF Job No.'));
 assert.equal(Number(nodes(label).find(node => node.type === 'input').props.value), 1118);
 await flush(); await flush();
 assert.deepEqual(searches, ['1118']);
});
test('typed ERP search preserves the default card until the reviewer selects a different result', async () => {
 const h = harness(); await open(h);
 const searched = { ...cards[1], cardKey: 'jc1205', jobCardNumber: 1205, jobName: 'Innovative Sig 6', financialYear: '2026-27' };
 const requests = [];
 globalThis.fetch = async (url, options) => {
  requests.push({ url, method: options?.method || 'GET' });
  if (url.startsWith('/api/erp/job-cards?')) return Response.json({ cards: [searched], total: 1 });
  return Response.json({ card: searched, operations: [{ operationId: 12050, operationName: 'FOLDING' }], machines: [{ id: 7, name: 'FOLDING' }] });
 };
 const combo = () => nodes(h.render()).find(node => node.type === 'ErpJobCardSelect');
 assert.ok(!nodes(h.render()).some(node => node.type === 'input' && node.props.id === 'review-erp-card-search'));
 combo().props.onQueryChange('1205');
 await combo().props.onSearch('1205');
 const dropdown = () => nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === searched.cardKey));
 assert.equal(dropdown().props.value, 'jc60');
 const query = new URL(requests[0].url, 'http://mock').searchParams;
 assert.equal(query.get('search'), '1205'); assert.equal(query.get('manual'), '1'); assert.equal(query.get('jobNumber'), '60');
 const pdfLabel = nodes(h.render()).find(node => node.type === 'label' && text(node).startsWith('PDF Job No.'));
 assert.equal(Number(nodes(pdfLabel).find(node => node.type === 'input').props.value), 60);
 assert.ok(text(h.render()).includes('1 ERP Job Cards found'));
 assert.ok(!requests.some(request => request.url.includes('/options')));
 dropdown().props.onChange({ target: { value: searched.cardKey } }); await flush();
 assert.equal(dropdown().props.value, searched.cardKey);
 assert.ok(requests.some(request => request.url.includes('/1205/options')));
 assert.ok(requests.every(request => request.method === 'GET'));
});

test('ERP manual search keeps an existing confirmed selection until another card is chosen', async () => {
 const h = harness(); await open(h);
 nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === 'jc60')).props.onChange({ target: { value: 'jc60' } }); await flush();
 const combo = () => nodes(h.render()).find(node => node.type === 'ErpJobCardSelect');
 combo().props.onQueryChange('Other');
 globalThis.fetch = async () => Response.json({ cards: [cards[1]], total: 1 });
 await combo().props.onSearch('Other');
 const dropdown = nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === 'jc61'));
 assert.equal(dropdown.props.value, 'jc60');
 assert.ok(nodes(dropdown).some(child => child.props?.value === 'jc60'));
});

test('a manual search response cannot replace another row and its query resets when that row opens', async () => {
 const h = harness(); await open(h);
 const combo = () => nodes(h.render()).find(node => node.type === 'ErpJobCardSelect');
 combo().props.onQueryChange('1205');
 let finishSearch;
 globalThis.fetch = async url => url.includes('manual=1') ? new Promise(resolve => { finishSearch = resolve; })
  : Response.json(url.includes('/machines') ? { machines: [] } : { cards: [] });
 const pending = combo().props.onSearch('1205'); await flush();
 nodes(h.render()).find(node => node.type === 'ErpGroups').props.onReview({ ...row, id: 'next', jobNumber: 77 });
 await flush();
 finishSearch(Response.json({ cards: [{ ...cards[0], cardKey: 'stale-search', jobCardNumber: 1205 }], total: 1 }));
 await pending;
 assert.ok(!nodes(h.render()).some(node => node.type === 'option' && node.props.value === 'stale-search'));
 assert.equal(combo().props.query, '');
 assert.equal(combo().key, 'next');
});
test('failed row loading shows a retryable error instead of an empty workspace, and retry restores rows', async () => {
 const originalWindow=globalThis.window;
 globalThis.window={location:{search:'',pathname:'/pdf/erp-mapping'},history:{replaceState(){}}};
 let fail=true;
 globalThis.fetch=async url=>url.includes('entries=none')
  ?Response.json({configured:{erpLoggedIn:true},files:[{id:'pdf',name:'source.pdf'}],entries:[],stats:{}})
  :fail?Response.json({error:'Workspace query failed'},{status:500})
  :Response.json({configured:{erpLoggedIn:true},files:[],entries:[row],skills:{},stats:{}});
 try{
  const h=harness('/pdf/erp-mapping');h.render();
  assert.ok(text(h.render()).includes('Loading extracted rows'));
  assert.ok(!text(h.render()).includes('No extracted rows'));
  const cleanup=h.effects.find(effect=>effect.deps?.length===1&&effect.deps[0]==='/api/imports').callback();
  await flush();await flush();
  const failed=h.render();
  assert.ok(nodes(failed).some(node=>node.props?.role==='alert'&&text(node).includes('Stored rows are preserved')));
  assert.ok(!text(failed).includes('No extracted rows'));
  fail=false;
  await button(h,'Retry loading data').props.onClick();
  assert.ok(!text(h.render()).includes('Production data could not be loaded'));
  assert.ok(text(h.render()).includes('Smart Scholars'));
  cleanup();
 }finally{globalThis.window=originalWindow;}
});


test('selected JC with no machine reports the machine field in one alert', async () => {
 const h = harness(); await open(h);
 nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === 'jc60')).props.onChange({ target: { value: 'jc60' } });
 await flush();
 const operation = nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => child.props?.value === 3183));
 operation.props.onChange({ target: { value: '3183' } });
 const machine = nodes(h.render()).find(node => (node.type === 'select' || node.type === 'ErpJobCardSelect') && nodes(node).some(child => text(child) === 'Select machine used'));
 machine.props.onChange({ target: { value: '' } });
 await button(h, 'Confirm ERP mapping').props.onClick();
 const alerts = nodes(h.render()).filter(node => node.props?.role === 'alert');
 assert.equal(alerts.length, 1);
 assert.equal(text(alerts[0]), 'Select machine.');
});


for (const pathname of ['/pdf/by-group', '/pdf/erp-mapping']) test(`refresh on ${pathname} keeps historical warnings closed and explicit Save opens them`, async () => {
 const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
 let poll;
 globalThis.setInterval = callback => { poll = callback; return 1; };
 globalThis.clearInterval = () => {};
 const waiting = { ...row, jobCardNumber: 306, selectedOperationId: 3183, actualMachineId: 12, reviewed: true, status: 'MATCHED', jobName: 'Penguine Book', processType: 'LAMINATION', fileName: 'post press (2).pdf', saveQueue: { status: 'CONFIRMATION_REQUIRED', jobId: 'old-job' }, pendingSaveWarningToken: 'fresh-bound-token', pendingSaveWarnings: ['Quantity exceeds pending'], overQuantity: { completedQty: 4750, pendingQty: 20, excessQty: 4730 } };
 const snapshot = { results: [{ id: row.id, jobId: 'old-job', status: 'CONFIRMATION_REQUIRED' }], entries: [waiting], batches: [], active: 0 };
 const calls = [];
 globalThis.fetch = async (url, options) => { calls.push({ url, method: options?.method }); return Response.json(url === '/api/entries/save-queue' ? snapshot : url.startsWith('/api/imports') ? { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting], files: [], skills: {}, stats: {} } : { row: waiting }); };
 try {
  // Two independent mounts model a browser reload, with all notification refs reset.
  for (let reload = 0; reload < 2; reload++) {
   const h = harness(pathname); h.render();
   h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting] };
   h.render();
   const effect = h.effects.find(value => value.deps?.[2] === 'live');
   const cleanup = effect.callback(); await flush();
   await poll();
   assert.ok(!nodes(h.render()).some(node => node.type === 'IssuePopup'));
   assert.equal(calls.filter(call => call.url.includes('rowId=')).length, 0);
   assert.equal(calls.filter(call => call.method === 'POST').length, 0);
   if (pathname === '/pdf/erp-mapping' && reload === 1) {
    await button(h, 'Save to ERP').props.onClick();
    const popup = nodes(h.render()).find(node => node.type === 'IssuePopup');
    assert.equal(popup.props.row.id, waiting.id);
    assert.equal(popup.props.sharedConfirmation, true);
    assert.ok(popup.props.issues.some(issue => issue.code === 'qty_over_pending'));
    popup.props.onClose();
    await poll();
    assert.ok(!nodes(h.render()).some(node => node.type === 'IssuePopup'));
   }
   cleanup();
  }
 } finally { globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; }
});

test('a new warning during an active session still opens confirmation without saving automatically', async () => {
 const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
 let poll;
 globalThis.setInterval = callback => { poll = callback; return 1; };
 globalThis.clearInterval = () => {};
 let snapshot = { results: [], entries: [], batches: [], active: 1 };
 const waiting = { ...row, pendingSaveWarningToken: 'token', pendingSaveWarnings: ['Check ERP pending'] };
 const calls = [];
 globalThis.fetch = async (url, options) => { calls.push({ url, method: options?.method }); return Response.json(url === '/api/entries/save-queue' ? snapshot : url.startsWith('/api/imports') ? { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting], files: [], skills: {}, stats: {} } : { row: waiting }); };
 try {
  const h = harness(); h.render();
  h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true, pdfWriteMode: 'live' } };
  h.render();
  const cleanup = h.effects.find(value => value.deps?.[2] === 'live').callback(); await flush();
  snapshot = { ...snapshot, active: 0, results: [{ id: row.id, jobId: 'new-job', status: 'CONFIRMATION_REQUIRED' }] };
  await poll();
  assert.ok(nodes(h.render()).some(node => node.type === 'IssuePopup' && node.props.sharedConfirmation));
  assert.ok(calls.filter(call => call.method === 'POST').every(call => call.url === '/api/entries/save-queue'));
  cleanup();
 } finally { globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; }
});

test('idle PDF discovery polls once a minute and skips hidden tabs while active extraction stays responsive', async t => {
 const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval, originalWindow = globalThis.window, originalDocument = globalThis.document;
 let poll, now = 0, reads = 0;
 t.mock.method(Date, 'now', () => now);
 globalThis.window = { ...originalWindow, setInterval: callback => { poll = callback; return 1; }, clearInterval() {} };
 globalThis.document = { hidden: false };
 globalThis.fetch = async () => { reads++; return Response.json({ files: [], entries: [] }); };
 const h = harness(); h.render();
 h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true }, files: [] };
 h.render();
 const latest = h.effects.find(value => value.deps?.length === 1 && value.deps[0] === h.state[0].files);
 latest.callback();
 const cleanup = h.effects.find(value => value.callback.toString().includes('/api/imports?entries=queue')).callback();
 try {
  await poll(); assert.equal(reads, 1);
  now = 5000; await poll(); assert.equal(reads, 1);
  now = 60000; await poll(); assert.equal(reads, 2);
  now = 120000; globalThis.document.hidden = true; await poll(); assert.equal(reads, 2);
  h.state[0] = { ...h.state[0], files: [{ id: 'active', status: 'EXTRACTING' }] };
  h.render(); h.effects.find(value => value.deps?.length === 1 && value.deps[0] === h.state[0].files).callback();
  await poll(); assert.equal(reads, 3);
  now += 5000; await poll(); assert.equal(reads, 4);
 } finally {
  cleanup(); globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear;
  if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
  if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
 }
});


test('slow ERP search has a matching deadline, contextual timeout and a safe successful retry', async t => {
 const h=harness(); h.render(); h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 const timers=[], calls=[]; const nativeTimeout=globalThis.setTimeout;
 t.mock.method(globalThis,'setTimeout',(callback,ms,...args)=>{timers.push(ms);return nativeTimeout(callback,ms,...args);});
 let fail=true;
 globalThis.fetch=async (url,options)=>{
  calls.push({url,method:options?.method || 'GET'});
  if(url.startsWith('/api/erp/job-cards?')) {
   if(fail) throw Object.assign(new Error('Request timed out. Refresh to check the latest status.'),{code:'REQUEST_TIMEOUT'});
   return Response.json({cards,suggestedJobCardKey:'jc60',autoSelected:true});
  }
  if(url.includes('/60/options')) return Response.json({card:cards[0],operations:[{operationId:3183,operationName:'FOLDING'}],machines:[{id:7,name:'FOLDING'}]});
  return Response.json({machines:[{id:7,name:'FOLDING'}]});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview(row); await flush(); await flush();
 assert.match(text(nodes(h.render()).find(node=>node.props?.role==='alert')), /ERP Job Card search timed out.*Find Job Card again/);
 assert.ok(timers.includes(120000));
 fail=false; await button(h,'Find Job Card').props.onClick(); await flush();
 assert.doesNotMatch(text(h.render()), /ERP Job Card search timed out/);
 assert.ok(calls.every(call=>call.method==='GET'));
});

test('operation lookup timeout explains which data failed and cannot submit an incomplete mapping', async () => {
 const h=harness(); h.render(); h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 const writes=[];
 globalThis.fetch=async (url,options)=>{
  if(options?.method==='POST') writes.push(url);
  if(url.startsWith('/api/erp/job-cards?')) return Response.json({cards,suggestedJobCardKey:'jc60',autoSelected:true});
  if(url.includes('/60/options')) throw Object.assign(new Error('Request timed out.'),{code:'REQUEST_TIMEOUT'});
  return Response.json({machines:[{id:7,name:'FOLDING'}]});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview(row); await flush(); await flush();
 assert.match(text(nodes(h.render()).find(node=>node.props?.role==='alert')), /ERP operation options timed out.*Select the Job Card again/);
 await button(h,'Confirm ERP mapping').props.onClick();
 assert.deepEqual(writes,[]);
});

test('operations render while machines are pending and a later catalogue survives changing the selected card', async () => {
 const h=harness(); h.render(); h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 let completeMachines;
 const requests=[];
 globalThis.fetch=async url=>{
  requests.push(url);
  if(url==='/api/erp/machines') return new Promise(resolve=>{completeMachines=resolve;});
  if(url.startsWith('/api/erp/job-cards?')) return Response.json({cards,suggestedJobCardKey:'jc60',autoSelected:true});
  assert.equal(new URL(url,'http://localhost').searchParams.get('includeMachines'),'0');
  return Response.json({card:cards[0],operations:[{operationId:3183,operationName:'FOLDING'}],machines:[],machinesIncluded:false});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview(row); await flush(); await flush();
 assert.ok(nodes(h.render()).some(node=>node.type==='option' && node.props.value===3183));
 assert.match(text(h.render()),/Loading ERP machines/);
 nodes(h.render()).find(node=>node.type==='ErpJobCardSelect').props.onChange({target:{value:'jc60'}}); await flush();
 completeMachines(Response.json({machines:[{id:7,name:'FOLDING'}]})); await flush(); await flush();
 assert.ok(nodes(h.render()).some(node=>node.type==='option' && node.props.value===7));
 assert.doesNotMatch(text(h.render()),/Loading ERP machines/);
 assert.equal(requests.filter(url=>url==='/api/erp/machines').length,1);
});

test('machine failure preserves operations and retry reloads only machines without submitting a mapping', async () => {
 const h=harness(); h.render(); h.state[0]={...h.state[0],configured:{erpLoggedIn:true}};
 let machineCalls=0, optionCalls=0; const writes=[];
 globalThis.fetch=async (url,options)=>{
  if(options?.method==='POST') writes.push(url);
  if(url==='/api/erp/machines') {
   if(++machineCalls===1) return Response.json({error:'ERP read timed out. Retry the lookup.'},{status:504});
   return Response.json({machines:[{id:7,name:'FOLDING'}]});
  }
  if(url.startsWith('/api/erp/job-cards?')) return Response.json({cards,suggestedJobCardKey:'jc60',autoSelected:true});
  optionCalls++;
  return Response.json({card:cards[0],operations:[{operationId:3183,operationName:'FOLDING'}],machines:[],machinesIncluded:false});
 };
 nodes(h.render()).find(node=>node.type==='ErpGroups').props.onReview(row); await flush(); await flush();
 assert.match(text(h.render()),/ERP machine list is unavailable/);
 assert.ok(nodes(h.render()).some(node=>node.type==='option' && node.props.value===3183));
 await button(h,'Confirm ERP mapping').props.onClick();
 assert.deepEqual(writes,[]);
 const before=optionCalls;
 await button(h,'Retry machines').props.onClick(); await flush();
 assert.equal(machineCalls,2); assert.equal(optionCalls,before);
 assert.doesNotMatch(text(h.render()),/ERP machine list is unavailable/);
 assert.ok(nodes(h.render()).some(node=>node.type==='option' && node.props.value===7));
 assert.deepEqual(writes,[]);
});
