import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';

const root = new URL('../', import.meta.url);
registerHooks({ resolve(specifier, context, next) {
  // This CLI executes server code in Node; the marker has no runtime services.
  if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
  if (specifier.startsWith('@/') || specifier.startsWith('.')) {
    const url = specifier.startsWith('@/') ? new URL(`src/${specifier.slice(2)}`, root) : new URL(specifier, context.parentURL);
    if (url.protocol === 'file:' && !/\.[a-z]+$/i.test(url.pathname)) {
      for (const extension of ['.js', '.mjs']) if (existsSync(fileURLToPath(url) + extension)) {
        return { url: pathToFileURL(fileURLToPath(url) + extension).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
} });

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);




const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:6,serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
try{await client.connect();const db=client.db(process.env.MONGODB_DB);if(db.databaseName!=='parasoffset')throw Error('Database differs');
const manifest=await db.collection('dispatch_json_imports').findOne({readbackVerified:true},{sort:{createdAt:-1},projection:{companyKey:1}});
const ids=['6af70998a7c8cc6c8aee7bfe','6af70998a7c8cc6c8aee7bff','6af70998a7c8cc6c8aee7c00','6af70998a7c8cc6c8aee7c03'];
const {ObjectId}=await import('mongodb');
const rows=await db.collection('dispatch_lines').find({_id:{$in:ids.map(id=>new ObjectId(id))},detailedSalesImportId:manifest._id,companyKey:manifest.companyKey,quantityRole:'physical_item',reviewHold:{$exists:false},attemptId:{$in:[null]},'postingApproval.importId':manifest._id}).toArray();
if(rows.some(r=>r.linkedDnNos||!['2178/2026-27','2239/2026-27'].includes(r.voucherNumber)))throw Error('This targeted queue requires the approved standalone invoice items');
const {startReceivedPush,stepReceivedPush}=await import('../src/lib/dispatch-received-push.js');
const key='user-approved-independent-sep-oct-2026-11-14';
let run=await startReceivedPush(db,{type:'user',userId:'explicit-user-sep-oct-posting-2026-11-14'},{key,scope:{companyKey:manifest.companyKey,_id:{$in:rows.map(r=>r._id)}}});
const report={startedAt:new Date(),selected:rows.map(r=>({voucher:r.voucherNumber,job:r.jobReference,quantity:r.quantity,description:r.description})),run,results:[]};
console.log(JSON.stringify({stage:'start',selected:report.selected,run}));
while(run.status==='RUNNING'){
 run=await stepReceivedPush(db,run.runId,key);report.run=run;report.results.push(run.lastResult);
 await writeFile('output/verified-sales-posting/independent-items-result.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(run));
}
report.readback=await db.collection('dispatch_lines').find({_id:{$in:ids.map(id=>new ObjectId(id))}},{projection:{voucherNumber:1,jobReference:1,quantity:1,processingState:1,erpTransactionId:1,verifiedAt:1,flags:1,proposedPayloads:1,attemptId:1,lastTechnicalError:1}}).toArray();
await writeFile('output/verified-sales-posting/independent-items-result.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({stage:'done',run,readback:report.readback}));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close();}
