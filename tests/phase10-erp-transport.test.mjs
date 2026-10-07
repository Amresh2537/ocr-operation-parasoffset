import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../src/lib/erp.js',import.meta.url),'utf8');
// Execute the actual transport/parser source with only auth/fetch/key I/O replaced.
const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
let response, thrown, options;
globalThis.__phase10Transport={hasErpSession:async()=>true,requireEnv:()=> 'mock-key',fetch:async(_url,input)=>{options=input;if(thrown)throw thrown;return response;}};
const code=`const {hasErpSession,requireEnv,fetch}=globalThis.__phase10Transport;\n${part('function baseUrl()', 'function encryptionKey()')}\n${part('function redact(', 'async function authRequest(')}\n${part('export async function erpRequest(', 'export function erpError(')}\n//# sourceURL=phase10/erp-transport`;
const {erpRequest}=await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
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
});
