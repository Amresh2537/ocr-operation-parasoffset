// Read-only Tally snapshot for the user's correction workbook. No ERP writes.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { open, writeFile, mkdir } from 'node:fs/promises';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
const companyKey=String(process.env.TALLY_COMPANY_NAME||'').trim().toLowerCase().replace(/\s+/g,' ');
if(!companyKey||process.env.MONGODB_DB!=='parasoffset')throw Error('Unexpected company/database');
const dir='output/tally-excel-2026-11-14', from='2026-04-01', to='2026-11-14';
await mkdir(dir,{recursive:true});
const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000,socketTimeoutMS:60000,maxPoolSize:2});
const startedAt=new Date();
try{
  await client.connect();const db=client.db(process.env.MONGODB_DB);
  const scope={companyKey,voucherDate:{$gte:from,$lte:to}};
  const manifest={startedAt,from,to,companyKey,database:db.databaseName,erpWrites:0,databaseWrites:0,collections:{},fields:{},presence:{},posting:{}};
  for(const collection of ['dispatch_lines','dispatch_documents']){
    const expected=await db.collection(collection).countDocuments(scope,{maxTimeMS:15000});
    const handle=await open(`${dir}/${collection}.ndjson`,'w',0o600);
    let count=0;const fields=new Set();
    try{
      const cursor=db.collection(collection).find(scope,{batchSize:30,maxTimeMS:30000});
      for await(const record of cursor){
        const row=expandDispatchSources(record);
        for(const k of Object.keys(row))fields.add(k);
        if(collection==='dispatch_lines'){
          const status=dispatchPostingStatus(row);row.exportPostingStatus=status;
          manifest.posting[status.state]=(manifest.posting[status.state]||0)+1;
          const presence=String(row.sourcePresent);manifest.presence[presence]=(manifest.presence[presence]||0)+1;
        }
        await handle.write(JSON.stringify(row)+'\n');count++;
        if(count%500===0)console.log(JSON.stringify({collection,exported:count,expected}));
      }
    }finally{await handle.close();}
    manifest.collections[collection]={expected,exported:count};manifest.fields[collection]=[...fields].sort();
    if(expected!==count)throw Error(`Source count changed for ${collection}; refresh required.`);
    console.log(JSON.stringify({collection,exported:count,keys:fields.size}));
  }
  const [worker,policy,syncs]=await Promise.all([
    db.collection('dispatch_settings').findOne({_id:'automatic-worker'},{projection:{companyKey:1,status:1,heartbeatAt:1,lastCompletedAt:1,lastError:1}}),
    db.collection('dispatch_settings').findOne({_id:'received-automation'},{projection:{companyKey:1,enabled:1,updatedAt:1}}),
    db.collection('dispatch_sync_runs').find({companyKey},{projection:{startedAt:1,completedAt:1,status:1,maxAlterId:1,syncMode:1,documents:1,lines:1}}).sort({startedAt:-1}).limit(5).toArray(),
  ]);
  Object.assign(manifest,{completedAt:new Date(),worker,policy,recentSyncs:syncs});
  await writeFile(`${dir}/manifest.json`,JSON.stringify(manifest,null,2),{mode:0o600});
  console.log(JSON.stringify(manifest));
}catch(error){console.error(JSON.stringify({name:error.name,code:error.code||null,message:String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g,'[redacted]')}));process.exitCode=1;}finally{await client.close();}
