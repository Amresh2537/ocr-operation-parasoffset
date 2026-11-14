import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';

const root = new URL('../../', import.meta.url);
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

if(process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:6,serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
const report={startedAt:new Date().toISOString(),period:'2026-10',results:[]};
try {
 await client.connect();const db=client.db('parasoffset');
 const policy=await db.collection('dispatch_settings').findOne({_id:'received-automation',enabled:true});
 if(!policy || policy.companyKey!==String(process.env.TALLY_COMPANY_NAME||'').trim().toLowerCase().replace(/\s+/g,' ')) throw Error('Company authorization differs');
 const scope={companyKey:policy.companyKey,$and:[{voucherDate:{$gte:'2026-10-01',$lte:'2026-10-31'}}]};
 const states=()=>db.collection('dispatch_lines').aggregate([{$match:{...scope,sourcePresent:true}},{$group:{_id:{type:'$voucherTypeName',state:'$processingState'},count:{$sum:1}}}]).toArray();
 report.before=await states();
 const {startReceivedPush,stepReceivedPush}=await import('../../src/lib/dispatch-received-push.js');
 const key='user-october-2026-posting-2026-11-14';
 let run=await startReceivedPush(db,{type:'automatic-received',userId:policy.enabledBy,companyKey:policy.companyKey,generation:policy.generation,authorization:'User requested posting stored October data to ERP.'},{key,scope});
 report.run=run;console.log(JSON.stringify({stage:'start',run}));
 while(run.status==='RUNNING') {
  run=await stepReceivedPush(db,run.runId,key);report.run=run;report.results.push(run.lastResult);
  await writeFile('output/october-erp-posting/result.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify({stage:'voucher',processed:run.processedVouchers,total:run.totalVouchers,result:run.lastResult,totals:run.totals}));
 }
 report.after=await states();report.finishedAt=new Date().toISOString();
 report.held=await db.collection('dispatch_lines').find({...scope,sourcePresent:true,processingState:{$nin:['POSTED','ALREADY_RECORDED']}},{projection:{voucherNumber:1,voucherTypeName:1,itemName:1,processingState:1,flags:1,jobReference:1,serialReference:1}}).toArray();
 await writeFile('output/october-erp-posting/result.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify({stage:'done',run,after:report.after}));
} catch(e){console.error(JSON.stringify({error:e.name,message:e.message.replace(/mongodb(?:\+srv)?:\/\/\S+/g,'[redacted]')}));process.exitCode=1}finally{await client.close()}
