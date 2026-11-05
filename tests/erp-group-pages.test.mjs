import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { loadGroupListPage } from '../src/lib/erp-group-pages.mjs';
import { erpGroupList } from '../src/lib/erp-groups.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

function fixture() {
  const files = Array.from({length:7},(_,i)=>({_id:new ObjectId(),createdAt:new Date(`2026-10-${String(i+1).padStart(2,'0')}T10:00:00Z`)}));
  const entries = files.map((file,i)=>({_id:new ObjectId(),fileId:file._id,fileName:`file-${i}.pdf`,jobNumber:100+i,status:'PENDING_REVIEW',quantity:10,page:1,sourceRow:'Row 1'}));
  entries.push({...entries[6],_id:new ObjectId(),sourceRow:'Row 2'});
  entries.push({_id:new ObjectId(),fileId:'legacy.pdf',fileName:'legacy.pdf',jobNumber:999,status:'PENDING_REVIEW',quantity:10});
  return {files,entries,db:memorySaveDb({files,entries})};
}

test('newest PDF is returned first with complete groups, then every older and orphan group arrives once', async () => {
  const {db,files,entries} = fixture();
  const first = await loadGroupListPage(db);
  assert.equal(first.groups.length,1);
  assert.equal(first.groups[0].sourceFileId,String(files[6]._id));
  assert.equal(first.groups[0].pending,2,'A PDF group must not be split across pages');
  assert.deepEqual(first.loadedFileIds,[String(files[6]._id)]);
  assert.ok(first.nextCursor);
  const groups=[...first.groups];let cursor=first.nextCursor,pages=1;
  while(cursor){const page=await loadGroupListPage(db,cursor);groups.push(...page.groups);cursor=page.nextCursor;assert.ok(++pages<10);}
  assert.equal(new Set(groups.map(g=>g.key)).size,groups.length);
  assert.deepEqual(new Set(groups.map(g=>g.key)),new Set(erpGroupList(entries,files).map(g=>g.key)));
  assert.equal(groups.at(-1).sourceFileId,'legacy.pdf');
});

test('new uploads between pages do not shift the cursor or duplicate existing files',async()=>{
  const {db}=fixture();const first=await loadGroupListPage(db);
  const file={_id:new ObjectId(),createdAt:new Date('2026-11-05T10:00:00Z')};
  db.state.files.push(file);db.state.entries.push({_id:new ObjectId(),fileId:file._id,jobNumber:2000,status:'PENDING_REVIEW',quantity:10});
  const rest=[];let cursor=first.nextCursor;
  while(cursor){const page=await loadGroupListPage(db,cursor);rest.push(...page.groups);cursor=page.nextCursor;}
  assert.ok(!rest.some(g=>g.sourceFileId===String(file._id)));
  assert.equal(new Set([...first.groups,...rest].map(g=>g.key)).size,8);
  assert.equal((await loadGroupListPage(db)).groups[0].sourceFileId,String(file._id));
});

test('paged lists still resolve verified completions from a different PDF',async()=>{
  const old={_id:new ObjectId(),createdAt:new Date('2026-10-01')};const recent={_id:new ObjectId(),createdAt:new Date('2026-11-05')};
  const common={jobNumber:891,jobCardNumber:891,selectedOperationId:10,quantity:100,workDate:'2026-11-02',shift:'Night'};
  const saved={...common,_id:new ObjectId(),fileId:old._id,status:'SAVED',completionId:4731};
  const pending={...common,_id:new ObjectId(),fileId:recent._id,status:'MATCHED'};
  const db=memorySaveDb({files:[old,recent],entries:[saved,pending]});
  const first=await loadGroupListPage(db);
  assert.equal(first.groups.length,1);
  assert.equal(first.groups[0].pending,0);
  assert.equal(first.groups[0].saved,1);
  assert.equal(first.completed.count,1);
  assert.equal(pending.status,'ALREADY_SAVED');
  assert.equal(pending.existingCompletion.completionId,4731);
});

test('legacy completion operation IDs still prevent duplicates across pages',async()=>{
  const old={_id:new ObjectId(),createdAt:new Date('2026-10-01')},recent={_id:new ObjectId(),createdAt:new Date('2026-11-05')};
  const common={jobNumber:891,jobCardNumber:891,quantity:100,workDate:'2026-11-02',shift:'Night'};
  const saved={...common,_id:new ObjectId(),fileId:old._id,status:'SAVED',operationId:10,completionId:4731};
  const pending={...common,_id:new ObjectId(),fileId:recent._id,status:'MATCHED',selectedOperationId:10};
  const db=memorySaveDb({files:[old,recent],entries:[saved,pending]});
  assert.equal((await loadGroupListPage(db)).groups[0].pending,0);
  assert.equal(pending.status,'ALREADY_SAVED');
});

test('invalid cursors fail explicitly rather than restarting or hiding remaining work',async()=>{
  const {db}=fixture();
  for(const cursor of ['invalid!',Buffer.from(JSON.stringify({v:1,phase:'files'})).toString('base64url')]){
    await assert.rejects(loadGroupListPage(db,cursor),error=>error.status===400);
  }
});
