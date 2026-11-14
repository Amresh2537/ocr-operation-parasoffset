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




const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:8,serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
try{await client.connect();const db=client.db(process.env.MONGODB_DB);if(db.databaseName!=='parasoffset')throw Error('Database differs');
const manifest=await db.collection('dispatch_json_imports').findOne({readbackVerified:true},{sort:{createdAt:-1},projection:{companyKey:1}});
const rows=await db.collection('dispatch_lines').find({detailedSalesImportId:manifest._id,sourcePresent:true,quantityRole:'physical_item',reviewHold:{$exists:false},attemptId:{$in:[null]}}).toArray();
const {listDispatchTransactions}=await import('../src/lib/dispatch-erp-client.js');const transactions=await listDispatchTransactions();
const {reconcileDetailedDispatch}=await import('../src/lib/dispatch-detailed-reconciliation.mjs');
const {evaluateDispatchLine}=await import('../src/lib/dispatch-processing.js');
const candidates=rows.filter(row=>!['POSTED','ALREADY_RECORDED'].includes(row.processingState)&&reconcileDetailedDispatch(row,transactions,rows.filter(other=>other.voucherGuid===row.voucherGuid&&String(other._id)!==String(row._id))));
console.log(JSON.stringify({stage:'candidates',count:candidates.length}));
const report={startedAt:new Date(),erpWrites:0,results:[]};
for(let offset=0;offset<candidates.length;offset+=3){
 const results=await Promise.allSettled(candidates.slice(offset,offset+3).map(async row=>{
  const result=await evaluateDispatchLine(db,row._id,{actor:{type:'user',userId:'explicit-user-sep-oct-posting-2026-11-14'},autoPost:false,strictDocument:true});
  return {id:String(row._id),voucher:row.voucherNumber,state:result.processingState,transaction:result.erpTransactionId,flags:result.flags};
 }));
 for(const result of results){report.results.push(result.status==='fulfilled'?result.value:{error:result.reason.message});}
 await writeFile('output/verified-sales-posting/reconciliation-result.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify({processed:report.results.length,results:report.results.slice(-3)}));
}
report.finishedAt=new Date();await writeFile('output/verified-sales-posting/reconciliation-result.json',JSON.stringify(report,null,2));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close();}
