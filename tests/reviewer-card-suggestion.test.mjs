import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewerCardSuggestion } from '../src/lib/reviewer-card-suggestion.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const candidate = { cardKey:'306:2026-27', jobCardNumber:306, score:.74, closed:false, nameConflict:false, operationAvailable:true, financialYear:'2026-27', jobName:'Innovative', clientName:'Party' };
const body = { cards:[candidate], suggestedJobCardKey:candidate.cardKey, jobNameMatchScore:74, autoSelected:false, matchMethod:'token-text-matching' };

test('missing PDF Job No does not discard a unique plausible name recommendation', () => {
 assert.equal(reviewerCardSuggestion(body,{jobName:'Innovative'}),candidate);
 assert.equal(reviewerCardSuggestion({...body,autoSelected:true}),candidate);
});
test('the highest percentage is prefilled even when the runner-up is close', () => {
 const runner={...candidate,cardKey:'307:2026-27',jobCardNumber:307,score:.72};
 assert.equal(reviewerCardSuggestion({...body,cards:[runner,candidate]}),candidate);
 assert.equal(reviewerCardSuggestion({...body,jobNameMatchScore:40}),candidate);
});
test('a different written job number blocks name/AI prefill, including a stale selected key', () => {
 const source={jobNumber:110,jobCardKey:candidate.cardKey};
 assert.equal(reviewerCardSuggestion({...body,autoSelected:true},source),null);
 assert.equal(reviewerCardSuggestion({...body,matchMethod:'ai-recommendation',jobNameMatchScore:100},source),null);
});
test('an exact number with a party conflict cannot reuse a stale selected key', () => {
 const conflict={...candidate,jobCardNumber:1259,nameConflict:true};
 assert.equal(reviewerCardSuggestion({...body,cards:[conflict],autoSelected:true},{jobNumber:1259,jobCardKey:conflict.cardKey}),null);
});
test('AI recommendation can prefill a reviewed suggestion but cannot select closed or conflicting cards', () => {
 assert.equal(reviewerCardSuggestion({...body,matchMethod:'ai-recommendation',jobNameMatchScore:85}),candidate);
 for (const change of [{closed:true},{nameConflict:true}]) assert.equal(reviewerCardSuggestion({...body,autoSelected:true,cards:[{...candidate,...change}]}),null);
 assert.equal(reviewerCardSuggestion({...body,suggestedJobCardKey:'invented'}),candidate);
});

test('highest match wins over a stale recommendation or unconfirmed historical key', () => {
 const top={...candidate,cardKey:'352:2026-27',jobCardNumber:352,score:.65};
 const other={...candidate,cardKey:'1035:2026-27',jobCardNumber:1035,score:.58};
 const low={...candidate,cardKey:'40:2026-27',jobCardNumber:40,score:.50};
 const result={cards:[other,low,top],suggestedJobCardKey:other.cardKey,jobNameMatchScore:58};
 assert.equal(reviewerCardSuggestion(result,{jobName:'My First Library',jobCardKey:low.cardKey}),top);
 assert.equal(reviewerCardSuggestion(result,{jobName:'My First Library',jobCardKey:other.cardKey,jobCardSelectionConfirmed:true}),other);
 assert.deepEqual(result.cards,[other,low,top], 'Ranking does not mutate the API candidates');
 assert.equal(reviewerCardSuggestion({cards:[]}),null);
});

let aiFailure, strong, aiCalls, searchedSource, manualQuery, manualSource;
const services={
 getWorkspaceSkills:async()=>({matchingInstructions:'Compare the source title'}),
 discoverJobCards:async source=>{searchedSource=source;return {cards:[candidate,{...candidate,cardKey:'307:2026-27',jobCardNumber:307,score:.72}],suggested:candidate,autoSelected:strong,needsReview:!strong,terms:['Innovative']};},
 publicJobCard:card=>card,cardConflictMessage:()=>'',pdfErpMasterRequest:async()=>{},
 aiMatchJobCard:async()=>{aiCalls++;if(aiFailure)throw Error('SECRET upstream credential');return null;},
 errorResponse:error=>Response.json({error:error.message},{status:400}),
 searchErpJobCards:async (query, source)=>{manualQuery=query;manualSource=source;return {cards:[candidate],total:1};},
};
const {GET}=await applicationModule('src/app/api/erp/job-cards/route.js',services,new Set(['src/lib/workspace-skills.js','src/lib/job-card-match.mjs','src/lib/pdf-erp-cache.js','src/lib/ai-job-matcher.js','src/lib/http.js','src/lib/erp-card-search.mjs']));
test('manual ERP lookup keeps its query separate from the PDF number and never auto-selects',async()=>{
 const result=await (await GET(new Request('http://mock/job-cards?search=1205&manual=1&jobNumber=118&jobName=PDF%20title'))).json();
 assert.equal(manualQuery,'1205');assert.equal(manualSource.jobNumber,118);assert.equal(manualSource.jobName,'PDF title');
 assert.equal(result.autoSelected,false);assert.equal(result.matchMethod,'manual-erp-search');assert.equal(result.cards.length,1);
});
test('ambiguous individual search returns text suggestions without a paid AI call', async () => {
 strong=false;aiCalls=0;aiFailure=false;
 const response=await GET(new Request('http://mock/job-cards?search=Innovative'));
 const result=await response.json();
 assert.equal(response.status,200);assert.equal(aiCalls,0);
 assert.equal(result.matchMethod,'token-text-matching');assert.equal(result.suggestedJobCardKey,candidate.cardKey);
 assert.equal(result.cards.length,2);assert.equal(result.autoSelected,false);assert.equal(result.needsReview,true);
});
test('strong individual search remains read-only even when AI is unavailable', async () => {
 strong=true;aiCalls=0;aiFailure=true;
 const result=await (await GET(new Request('http://mock/job-cards?search=Innovative'))).json();
 assert.equal(aiCalls,0);assert.equal(result.matchMethod,'token-text-matching');assert.equal(result.autoSelected,true);
 assert.doesNotMatch(JSON.stringify(result),/SECRET/);
});
test('review search carries a prior JC as a candidate hint without treating it as a PDF number',async()=>{
 const response=await GET(new Request('http://mock/job-cards?search=Om%20Book&clientName=Penguine&previousJobCardNumber=1075&previousJobCardKey=jc1075'));
 assert.equal(response.status,200);
 assert.equal(searchedSource.previousJobCardNumber,1075);
 assert.equal(searchedSource.previousJobCardKey,'jc1075');
 assert.equal(searchedSource.clientName,'Penguine');
 assert.equal(searchedSource.jobNumber,undefined);
});

let generated, captured;
const matcherServices={requireAiConnection:async()=>({provider:'anthropic',model:'configured-model'}),generateExtractionJson:async input=>{captured=input;return generated;}};
const {aiMatchJobCard}=await applicationModule('src/lib/ai-job-matcher.js',matcherServices,new Set(['src/lib/ai-settings.js','src/lib/ai-generation.js']));
test('AI matching uses the configured provider and refuses keys outside supplied ERP candidates',async()=>{
 generated={selectedJobCardKey:candidate.cardKey,confidence:85,reason:'Matching title'};
 const result=await aiMatchJobCard({source:{jobName:'Innovative',reference:'Pages 101,99,51'},cards:[candidate]});
 assert.equal(result.cardKey,candidate.cardKey);assert.equal(captured.connection.provider,'anthropic');
 assert.ok(captured.schema.properties.selectedJobCardKey);
 assert.match(captured.content[0].text,/2026-27/);
 generated={selectedJobCardKey:'invented',confidence:100,reason:'Invented'};
 assert.equal(await aiMatchJobCard({source:{jobName:'Innovative'},cards:[candidate]}),null);
});
test('AI receives the written number and can only choose exact-number candidates',async()=>{
 const exact={...candidate,cardKey:'110:2026-27',jobCardNumber:110,jobName:'Faint title'};
 generated={selectedJobCardKey:candidate.cardKey,confidence:100,reason:'Similar title'};
 assert.equal(await aiMatchJobCard({source:{jobNumber:110,jobName:'Innovative'},cards:[candidate,exact]}),null);
 const input=JSON.parse(captured.content[0].text);
 assert.equal(input.source.jobNumber,110);
 assert.deepEqual(input.candidates.map(card=>card.jobCardNumber),[110]);
 generated={selectedJobCardKey:exact.cardKey,confidence:90,reason:'Written number matches'};
 assert.equal((await aiMatchJobCard({source:{jobNumber:110},cards:[candidate,exact]})).jobCardNumber,110);
 const previous=captured;
 assert.equal(await aiMatchJobCard({source:{jobNumber:110},cards:[candidate]}),null);
 assert.equal(captured,previous,'No paid call when the explicit number has no match');
});

test('JC 1173 is prefilled by highest title match even when planned operation is uncertain', () => {
 const top = {...candidate, cardKey:'1173:2026-27', jobCardNumber:1173, score:.76, operationAvailable:false};
 const runner = {...candidate, cardKey:'827:2026-27', jobCardNumber:827, score:.36, operationAvailable:true};
 const result = {cards:[top,runner], suggestedJobCardKey:top.cardKey};
 assert.equal(reviewerCardSuggestion(result, {jobName:'1173 set-1 joy G.T. self strip',processType:'SPOT UV'}),top);
 assert.equal(reviewerCardSuggestion(result, {jobNumber:1173}),top);
 assert.equal(reviewerCardSuggestion(result, {jobCardKey:runner.cardKey,jobCardSelectionConfirmed:true}),runner);
});
