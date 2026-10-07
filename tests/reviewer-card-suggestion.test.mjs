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
test('close matches stay as suggestions instead of prefilling an arbitrary Job Card', () => {
 const runner={...candidate,cardKey:'307:2026-27',jobCardNumber:307,score:.72};
 assert.equal(reviewerCardSuggestion({...body,cards:[candidate,runner]}),null);
 assert.equal(reviewerCardSuggestion({...body,jobNameMatchScore:40}),null);
});
test('AI recommendation can prefill a reviewed suggestion but cannot select closed or conflicting cards', () => {
 assert.equal(reviewerCardSuggestion({...body,matchMethod:'ai-recommendation',jobNameMatchScore:85}),candidate);
 for (const change of [{closed:true},{nameConflict:true},{operationAvailable:false}]) assert.equal(reviewerCardSuggestion({...body,autoSelected:true,cards:[{...candidate,...change}]}),null);
 assert.equal(reviewerCardSuggestion({...body,suggestedJobCardKey:'invented'}),null);
});

let recommendation, aiFailure, strong, aiCalls;
const services={
 getWorkspaceSkills:async()=>({matchingInstructions:'Compare the source title'}),
 discoverJobCards:async()=>({cards:[candidate,{...candidate,cardKey:'307:2026-27',jobCardNumber:307,score:.72}],suggested:candidate,autoSelected:strong,needsReview:!strong,terms:['Innovative']}),
 publicJobCard:card=>card,cardConflictMessage:()=>'',pdfErpMasterRequest:async()=>{},
 aiMatchJobCard:async()=>{aiCalls++;if(aiFailure)throw Error('SECRET upstream credential');return recommendation;},
 errorResponse:error=>Response.json({error:error.message},{status:400}),
};
const {GET}=await applicationModule('src/app/api/erp/job-cards/route.js',services,new Set(['src/lib/workspace-skills.js','src/lib/job-card-match.mjs','src/lib/pdf-erp-cache.js','src/lib/ai-job-matcher.js','src/lib/http.js']));
test('ambiguous ERP search invokes AI and returns its exact FY card key and reason',async()=>{
 strong=false;aiFailure=false;aiCalls=0;recommendation={cardKey:'307:2026-27',jobCardNumber:307,confidence:85,reason:'Title and page references agree'};
 const response=await GET(new Request('http://mock/job-cards?search=Innovative'));
 const result=await response.json();
 assert.equal(response.status,200);assert.equal(aiCalls,1);
 assert.equal(result.matchMethod,'ai-recommendation');assert.equal(result.suggestedJobCardKey,recommendation.cardKey);
 assert.equal(result.cards[0].jobCardNumber,307);assert.equal(result.jobNameMatchScore,85);
 assert.equal(result.matchReason,recommendation.reason);
});
test('strong text match avoids a paid AI call; AI failure still returns ranked ERP suggestions',async()=>{
 strong=true;aiCalls=0;aiFailure=false;
 let result=await (await GET(new Request('http://mock/job-cards?search=Innovative'))).json();
 assert.equal(aiCalls,0);assert.equal(result.matchMethod,'token-text-matching');
 strong=false;aiFailure=true;
 result=await (await GET(new Request('http://mock/job-cards?search=Innovative'))).json();
 assert.equal(result.cards.length,2);assert.match(result.aiNote,/unavailable/);
 assert.doesNotMatch(JSON.stringify(result),/SECRET/);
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
