import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discoverJobCards, normalizeJobCard, rankJobCandidates, validateCardIdentity, operationAvailability, selectCardVersion, scopeCardOperations, tokenJobScore } from '../src/lib/job-card-match.mjs';
import { suggestedProductionDate } from '../src/lib/production-date.mjs';
import { rankMachineCandidates, suggestProductionMachine } from '../src/lib/machine-matcher.mjs';
import { rankJobCardsByName, jobNumberFromText } from '../src/lib/production-auto-match.js';

const rawCards = JSON.parse(readFileSync(new URL('../fixtures/phase8-job-cards.json', import.meta.url))).cards;
const jc397 = rawCards.find(c => c.jobCardNumber === 397);
const jc814 = rawCards.find(c => c.jobCardNumber === 814);
const B = { jobNumber:397, jobName:'Pinwheel Book I Can Colour Princess', processType:'LAMINATION' };
const operation = { operationId:8268, operationName:'PRINTING', pendingQty:50, unit:'sheets' };

test('search slots refill without waiting for a slow batch member, keeping concurrency at four',async()=>{
  let releaseSlow,active=0,peak=0,started=0;
  const slow=new Promise(resolve=>{releaseSlow=resolve;});
  const pending=discoverJobCards({jobName:'Alpha Beta Gamma Delta Epsilon Zeta Eta'},async path=>{
    if(path==='/api/job-cards')return {code:200,body:[]};
    const index=started++; active++; peak=Math.max(peak,active);
    if(index===0)await slow;
    active--;
    return {code:200,body:[]};
  });
  try{
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(started>4,'Free slots must process later search terms before the first request finishes');
    assert.ok(peak<=4);
  }finally{releaseSlow();}
  await pending;
});

test('a repeated Set reference cannot recommend a different client and title', () => {
  const cards = [621, 620].map(id => normalizeJobCard({ id, jobCardNumber:id,
    clientName:'VEE PEE CREATIONS PVT LTD', title:'VPKO 4612', reference:'Set 9' }));
  const result = rankJobCandidates(cards, { clientName:'Surbhi', jobName:'Budhiya', reference:'Set 9' });
  assert.equal(result.suggested, null);
  assert.equal(result.autoSelected, false);
  // An explicit matching job number still exposes the contradiction for review.
  const exact = rankJobCandidates(cards, { jobNumber:621, clientName:'Surbhi', jobName:'Budhiya', reference:'Set 9' });
  assert.equal(exact.suggested.nameConflict, true);
  assert.ok(exact.suggested.score < .2);
  assert.equal(exact.autoSelected, false);
});

test('a matching title cannot hide a contradictory client or suppress the full inventory search', async () => {
  const wrong = { id:621, jobCardNumber:621, clientName:'VEE PEE CREATIONS', title:'Budhiya' };
  const right = { id:812, jobCardNumber:812, clientName:'Surbhi', title:'Budhiya' };
  let inventoryRead = false;
  const result = await discoverJobCards({ clientName:'Surbhi', jobName:'Budhiya' }, async path => {
    if (path === '/api/job-cards') { inventoryRead = true; return { code:200, body:[wrong, right] }; }
    return { code:200, body:[wrong] };
  });
  assert.equal(inventoryRead, true);
  assert.equal(result.suggested.jobCardNumber, 812);
  assert.deepEqual(result.cards.map(card => card.jobCardNumber), [812]);
});

test('a generic Set reference alone is insufficient even when client and title are absent', () => {
  const card = normalizeJobCard({ id:621, jobCardNumber:621, reference:'Set 9' });
  assert.equal(rankJobCandidates([card], { reference:'Set 9' }).suggested, null);
});

test('FIX 1: all ERP title/name/client/reference fields participate in token scoring', () => {
  for (const fields of [{jobNames:[{name:'VPKO 4612'}]}, {productItems:[{nameOfJob:'VPKO 4612'}]}, {title:'VPKO 4612'}, {reference:'VPKO 4612'}, {poNumber:'VPKO 4612'}, {clientName:'VPKO 4612'}]) {
    const ranked = rankJobCandidates([normalizeJobCard({id:1,jobCardNumber:1,...fields})],{jobName:'VPKO 4612'});
    assert.equal(ranked.suggested.jobCardNumber,1);
    assert.equal(ranked.suggested.score,1);
  }
  assert.ok(tokenJobScore('पिनव्हील प्रिंसेस','pinvhil prinses') >= .9);
  assert.equal(tokenJobScore('VPKO 4612','VPKO4612'),1);
  assert.ok(tokenJobScore('VPKO 4612','VPKO4614') < .8);
  assert.ok(rankJobCardsByName([jc814],B)[0].score >= .8);
});
test('FIX 1/3: local inventory covers unindexed nested names, unrestricted token GETs', async () => {
  const paths=[];
  const result = await discoverJobCards({jobName:'VPKO 4612'}, async path => {
    paths.push(path);
    return {code:200,body:path==='/api/job-cards'?[{id:4,jobCardNumber:44,jobNames:[{name:'VPKO 4612'}]}]:[]};
  });
  assert.equal(result.suggested.jobCardNumber,44);
  for (const term of ['VPKO 4612','VPKO','vpko','4612']) assert.ok(paths.some(path=>new URL(path,'https://test').searchParams.get('search')===term));
  assert.ok(paths.every(path=>!path.includes('fyStart')&&!path.includes('status=')));
});
test('FIX 2/4: absent separate jobNumber is valid; block requires both identity and title conflict', () => {
  const card=normalizeJobCard(jc397);
  assert.equal(card.jobNumber,'');
  assert.equal(normalizeJobCard({id:999,jobNumber:397}).jobCardNumber,397);
  assert.equal(normalizeJobCard({id:397}).jobCardNumber,0);
  assert.equal(validateCardIdentity(B,card),null);
  assert.equal(validateCardIdentity({...B,jobNumber:999},card)?.includes('job name does not match'),true);
  assert.equal(validateCardIdentity({...B,jobNumber:999,jobName:'CALL PLUS POCKET'},card),null);
  const result=rankJobCandidates([card,normalizeJobCard(jc814)],B);
  assert.equal(result.autoSelected,false);
  assert.equal(result.needsReview,true);
  assert.equal(result.suggested.jobCardNumber,397);
  assert.equal(result.cards.find(c=>c.jobCardNumber===397).nameConflict,true);
});
test('written Job No wins over stronger names, status and planned operations', () => {
  const exact = normalizeJobCard({ id:110, jobCardNumber:110, title:'Unclear handwritten title', status:'closed', operationMachineLoads:[{operationName:'PRINTING'}] });
  const similar = normalizeJobCard({ id:999, jobCardNumber:999, title:'Copper', status:'Open', operationMachineLoads:[{operationName:'LAMINATION'}] });
  const result = rankJobCandidates([similar, exact], { jobNumber:110, jobName:'Copper', processType:'LAMINATION' });
  assert.equal(result.suggested.jobCardNumber,110);
  assert.equal(result.cards[0].jobCardNumber,110);
  assert.equal(result.needsReview,true);
  assert.equal(result.autoSelected,false);
  const missing = rankJobCandidates([similar], { jobNumber:110, jobName:'Copper' });
  assert.equal(missing.suggested,null);
  assert.equal(missing.autoSelected,false);
  assert.equal(missing.cards[0].jobCardNumber,999, 'Name alternatives remain visible for manual review');
  assert.equal(rankJobCandidates([exact], {jobNumber:'00110'}).suggested.jobCardNumber,110);
});
test('previous listing candidate remains visible after a fresh search without changing its ranking authority', async () => {
  const prior={id:1075,jobCardNumber:1075,title:'Om Board Book',clientName:'Other Publisher',status:'Closed'};
  const fresh={id:158,jobCardNumber:158,title:'Om Board Book',clientName:'Penguine',status:'Open'};
  const paths=[];
  const result=await discoverJobCards({jobName:'Om Board Book',clientName:'Penguine',previousJobCardNumber:1075},async path=>{
    paths.push(path);
    return {code:200,body:path==='/api/job-cards'?[fresh,prior]:[fresh]};
  });
  assert.ok(paths.some(path=>path.includes('search=1075')));
  assert.ok(paths.includes('/api/job-cards'),'Verify the previous card even after a strong name hit');
  assert.equal(result.cards[0].jobCardNumber,1075);
  assert.equal(result.cards[0].previousSuggestion,true);
  assert.equal(result.cards[0].nameConflict,true);
  assert.equal(result.suggested.jobCardNumber,158,'Prior suggestion does not override fresh evidence');
  const numbered=rankJobCandidates([prior,fresh].map(normalizeJobCard),{jobNumber:158,jobName:'Om Board Book',previousJobCardNumber:1075});
  assert.equal(numbered.cards[0].jobCardNumber,158);
  assert.equal(numbered.suggested.jobCardNumber,158);
});
test('a strong name search hit cannot suppress inventory verification of a written number', async () => {
  const wrong = { id:999, jobCardNumber:999, title:'Copper' };
  const exact = { id:110, jobCardNumber:110, title:'Different spelling' };
  let inventory = false;
  const result = await discoverJobCards({jobNumber:110, jobName:'Copper'}, async path => {
    if (path === '/api/job-cards') { inventory = true; return {code:200, body:[wrong,exact]}; }
    return {code:200, body:[wrong]};
  });
  assert.equal(inventory,true);
  assert.equal(result.suggested.jobCardNumber,110);
});
test('row Job No punctuation is read independently of inherited section numbers', () => {
  for (const label of ['Job no:-110', 'Job N.O. :- 110', 'Job No. - 110', 'JOBN-110', 'Job Number:110', 'Job-110']) {
    assert.equal(jobNumberFromText(`Header: Night Shift | Section: Job-1026 | Row: ${label} Copper | Qty 2600`),110,label);
  }
  assert.equal(jobNumberFromText('Header: Night | Section: Job No. 1026 | Row: Set 2 Copper Qty 2600'),1026);
  for (const text of ['Set 2 Copper Qty 2600', 'Job Name: Copper 110', 'Job-(2) Copper', 'P.O. 110 Size 14/31']) assert.equal(jobNumberFromText(text),null,text);
});
test('FIX 3: same number across FY survives and requires a version for operation scoping', () => {
  const cards=[normalizeJobCard({id:1,jobCardNumber:397,date:'2025-06-01',title:'Pinwheel Princess',operationMachineLoads:[{loadId:'old'}]}),normalizeJobCard({id:2,jobCardNumber:397,date:'2026-06-01',title:'Pinwheel Princess',operationMachineLoads:[{loadId:'new'}]})];
  const result=rankJobCandidates(cards,{jobNumber:397,jobName:'Pinwheel Princess'});
  assert.deepEqual(new Set(result.cards.map(c=>c.financialYear)),new Set(['2025-26','2026-27']));
  assert.equal(result.autoSelected,false);
  assert.throws(()=>selectCardVersion(cards,{jobCardNumber:397}),/multiple FYs/);
  assert.equal(selectCardVersion(cards,{jobCardNumber:397,jobCardKey:cards[0].cardKey}).cardId,'1');
  assert.deepEqual(scopeCardOperations([{loadId:'old'},{loadId:'new'}],cards[0],cards),[{loadId:'old'}]);
});
test('FIX 3/4: open before closed and planned operation before unplanned', () => {
  const cards=[{id:1,jobCardNumber:1,title:'Princess',status:'closed',operationMachineLoads:[{operationName:'LAMINATION'}]}, {id:2,jobCardNumber:2,title:'Princess',status:'in_progress',operationMachineLoads:[{operationName:'PRINTING'}]}, {id:3,jobCardNumber:3,title:'Princess',status:'in_progress',operationMachineLoads:[{operationName:'LAMINATION'}]}].map(normalizeJobCard);
  assert.deepEqual(rankJobCandidates(cards,{jobName:'Princess',processType:'LAMINATION'}).cards.map(c=>c.jobCardNumber),[3,2,1]);
});
test('FIX 5: no LAMINATION means explicit hold, no PRINTING selection', () => {
  for (const card of [jc397,jc814]) {
    const operations=card.operationMachineLoads.filter(load=>load.operationName).map((load,i)=>({...load,operationId:i+1,pendingQty:50}));
    const result=operationAvailability(operations,B);
    assert.equal(result.state,'operation_not_in_erp');
    assert.equal(result.result.autoSelected,null);
    assert.match(result.message,/LAMINATION operation is not available/);
  }
  assert.match(operationAvailability([operation],B).message,/PRINTING \(pending 50 sheets\)/);
  assert.equal(operationAvailability([{...operation,operationName:'LAMINATION'},{...operation,operationId:2,operationName:'LAMINATION'}],B).state,'needs_review');
});
test('FIX 6/7: A Sakurai #45 independent of JC, short recent years have no warning', () => {
  assert.equal(rankMachineCandidates([{id:45,name:'SAKURAI'}],'Sakurai').autoSelected.id,45);
  const context={referenceDate:'2026-10-02'};
  for (const date of ['28-09-26','28/09/26','28/09/026']) assert.equal(suggestedProductionDate(date,context).confirm,false);
  assert.equal(suggestedProductionDate('05/09/26',context).confirm,true);
  assert.equal(suggestedProductionDate('01/08/26',context).confirm,true);
  assert.equal(suggestedProductionDate('28/08/26',{referenceDate:'2027-01-01',uploadDate:'2026-09-01'}).confirm,false);
  assert.equal(suggestedProductionDate('18/08/26',{referenceDate:'2026-10-02T18:00:00Z'}).confirm,false);
  assert.equal(suggestedProductionDate('31/02/026',context),null);
});
test('FIX 6: unique operation machine and learned aliases retain their provenance', () => {
  const machines=[{id:45,name:'SAKURAI'},{id:12,name:'AUTO LAMINATION'}];
  assert.equal(suggestProductionMachine(machines,{sourceMachineName:'Sakurai'}).source,'header alias');
  const learned=suggestProductionMachine(machines,{sourceMachineName:'header typo'},[],{learnedMachineAliases:[{sourceName:'header typo',machineId:45}]});
  assert.equal(learned.source,'learned');
  const operations=Array.from({length:4},(_,i)=>({operationId:i+1,operationName:'LAMINATION',machineId:12}));
  assert.equal(suggestProductionMachine(machines,{processType:'LAMINATION'},operations).machine.id,12);
  assert.equal(suggestProductionMachine(machines,{processType:'LAMINATION'},operations).source,'header alias');
  assert.equal(suggestProductionMachine(machines,{processType:'LAMINATION'},[...operations,{operationId:5,operationName:'LAMINATION',machineId:45}]).machine.id,12);
});
