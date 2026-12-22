import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../src/lib/erp.js',import.meta.url),'utf8');
// Execute the actual transport/parser source with only auth/fetch/key I/O replaced.
const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
let response, thrown, options, handler, calls, deadlines, warnings;
globalThis.__phase10Transport={hasErpSession:async()=>true,requireEnv:()=> 'mock-key',
 console:{warn:message=>warnings.push(JSON.parse(message))},
 AbortSignal:{timeout:ms=>{deadlines.push(ms);return new AbortController().signal;}},
 fetch:async(url,input)=>{options=input;calls.push({url,...input});if(handler)return handler(url,input);if(thrown)throw thrown;return response;}};
const code=`const {hasErpSession,requireEnv,fetch,AbortSignal,console}=globalThis.__phase10Transport;\n${part('function baseUrl()', 'function encryptionKey()')}\n${part('function redact(', 'async function authRequest(')}\n${part('export async function erpRequest(', 'export function erpError(')}\n//# sourceURL=phase10/erp-transport`;
const {erpRequest}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
beforeEach(()=>{response=null;thrown=null;options=null;handler=null;calls=[];deadlines=[];warnings=[];});
test('ERP transport sends correct JSON payload with bounded timeout; parses JSON response',async()=>{
 thrown=null;response=new Response('{"id":901}',{status:201});
 const result=await erpRequest('POST','/api/schedule/completions',{operationId:12,completedQty:100});
 assert.equal(result.code,201);assert.equal(result.body.id,901);assert.deepEqual(JSON.parse(options.body),{operationId:12,completedQty:100});assert.equal(options.headers.Authorization,'Bearer mock-key');assert.ok(options.signal instanceof AbortSignal);assert.equal(options.redirect,'manual');
});
test('non-JSON ERP rejection retains HTTP/error evidence without inventing success',async()=>{
 response=new Response('quantity rejected',{status:422});const result=await erpRequest('POST','/api/schedule/completions',{});
 assert.equal(result.code,422);assert.equal(result.body,null);assert.equal(result.excerpt,'quantity rejected');
});
test('transport timeout reports uncertainty and does not retry',async()=>{
 thrown=new DOMException('timed out','TimeoutError');await assert.rejects(erpRequest('POST','/api/schedule/completions',{}),/write may have completed.*Verify/);thrown=null;
 assert.equal(calls.length,1);assert.deepEqual(deadlines,[20_000]);
});
test('slow ERP read gets a longer deadline and recovers once with a fresh signal',async()=>{
 handler=async()=>{if(calls.length===1)throw new DOMException('timed out','TimeoutError');return new Response('[{"id":12}]');};
 const result=await erpRequest('GET','/api/job-cards?search=123');
 assert.deepEqual(result.body,[{id:12}]);assert.equal(calls.length,2);
 assert.deepEqual(deadlines,[30_000,30_000]);assert.notEqual(calls[0].signal,calls[1].signal);
 assert.equal(options.cache,'no-store');assert.equal(warnings[0].path,'/api/job-cards');
});
test('repeated read timeouts stop after two attempts and return gateway timeout',async()=>{
 thrown=new DOMException('timed out','TimeoutError');
 await assert.rejects(erpRequest('GET','/api/schedule/machines'),error=>error.status===504&&error.retryable===true&&error.reasonCode==='erp_transport_failed'&&/two attempts/.test(error.message));
 assert.equal(calls.length,2);
});

test('interactive master reads can fail promptly without a second slow attempt; writes keep their fixed deadline',async()=>{
 thrown=new DOMException('timed out','TimeoutError');
 await assert.rejects(erpRequest('GET','/api/schedule/machines',undefined,{readTimeoutMs:12_000,readAttempts:1}),error=>error.status===504&&/Retry the lookup/.test(error.message));
 assert.equal(calls.length,1);assert.deepEqual(deadlines,[12_000]);
 calls=[];deadlines=[];
 await assert.rejects(erpRequest('POST','/api/schedule/completions',{}, {readTimeoutMs:1,readAttempts:2}),/write may have completed/);
 assert.equal(calls.length,1);assert.deepEqual(deadlines,[20_000]);
});
test('connection failure retries reads once but never replays writes',async()=>{
 thrown=new TypeError('fetch failed');
 await assert.rejects(erpRequest('GET','/api/schedule/machines'),error=>error.status===503);
 assert.equal(calls.length,2);calls=[];
 await assert.rejects(erpRequest('POST','/api/schedule/completions',{}),error=>error.retryable===false);
 assert.equal(calls.length,1);
});
test('body transfer timeout recovers for reads and preserves write uncertainty',async()=>{
 handler=async()=>calls.length===1?{text:async()=>{throw new DOMException('body stalled','AbortError');}}:new Response('[]');
 assert.deepEqual((await erpRequest('GET','/api/schedule/machines')).body,[]);
 assert.equal(calls.length,2);calls=[];
 await assert.rejects(erpRequest('POST','/api/schedule/completions',{}),/write may have completed/);
 assert.equal(calls.length,1);
});
test('HTTP rejections and programming errors are not retried',async()=>{
 response=new Response('{"error":"Unauthorized"}',{status:401});
 assert.equal((await erpRequest('GET','/api/schedule/machines')).code,401);assert.equal(calls.length,1);
 calls=[];thrown=new Error('unexpected error');
 await assert.rejects(erpRequest('GET','/api/schedule/machines'),/unexpected error/);assert.equal(calls.length,1);
});
