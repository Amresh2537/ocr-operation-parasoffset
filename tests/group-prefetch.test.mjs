import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroupPrefetch } from '../src/lib/group-prefetch.mjs';

const list='/api/entries/groups';
test('hover and click share a warm list and selected rows, including adoption before the list completes',async()=>{
  let resolveList;const calls=[];
  const listPromise=new Promise(resolve=>{resolveList=resolve;});
  const warm=createGroupPrefetch(async url=>{calls.push(url);return url===list?listPromise:{rows:[{id:'first-row'}]};});
  const pending=warm.warm();warm.warm();
  const adopted=warm.take(list);
  assert.ok(adopted);assert.equal(warm.take(list),null);
  resolveList({groups:[{key:'newest',pending:1}]});
  assert.equal((await adopted).groups[0].key,'newest');await pending;
  const rows=warm.take(`${list}?key=newest`);
  assert.deepEqual((await rows).rows,[{id:'first-row'}]);
  assert.deepEqual(calls,[list,`${list}?key=newest`]);
});

test('manual refresh invalidates warm results and prevents late old prefetches restoring stale rows',async()=>{
  let resolveList;const calls=[];
  const warm=createGroupPrefetch(async url=>{calls.push(url);return new Promise(resolve=>{resolveList=resolve;});});
  const pending=warm.warm();await Promise.resolve();
  warm.clear();resolveList({groups:[{key:'old',pending:1}]});await pending;
  assert.equal(warm.take(list),null);assert.equal(warm.take(`${list}?key=old`),null);
  assert.deepEqual(calls,[list]);
});

test('expired or rejected warm reads are not reused',async()=>{
  let time=0,reads=0;
  const warm=createGroupPrefetch(async()=>{reads++;return {groups:[]};},{now:()=>time,ttlMs:5000});
  await warm.warm();time=5001;assert.equal(warm.take(list),null);
  await warm.warm();assert.equal(reads,2);
  const failed=createGroupPrefetch(async()=>{throw new Error('network failed');});
  await assert.rejects(failed.warm(),/network failed/);assert.equal(failed.take(list),null);
});
