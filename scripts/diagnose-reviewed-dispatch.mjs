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




const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
try{await client.connect();const db=client.db(process.env.MONGODB_DB);if(db.databaseName!=='parasoffset')throw Error('Database differs');
const manifest=await db.collection('dispatch_json_imports').findOne({readbackVerified:true},{sort:{createdAt:-1},projection:{companyKey:1}});
const rows=await db.collection('dispatch_lines').find({detailedSalesImportId:manifest._id,sourcePresent:true,quantityRole:'physical_item'},{projection:{voucherGuid:1,voucherNumber:1,voucherDate:1,voucherTypeName:1,partyName:1,itemName:1,description:1,jobReference:1,serialReference:1,quantity:1,unit:1,challanNo:1,linkedDnNos:1,poNumber:1,lotReference:1,processingState:1,reviewHold:1,flags:1,detailedJsonMapping:1}}).toArray();
const {listDispatchOrders,findFmsEntries}=await import('../src/lib/dispatch-erp-client.js');const orders=await listDispatchOrders();
const {evaluateDispatchRules}=await import('../src/lib/dispatch-rules.mjs');const {dispatchSourceReferences}=await import('../bridge/dispatch-references.mjs');
const report={at:new Date(),orderCount:orders.length,readOnly:true,rows:[]};
for(const row of rows){const sameJob=orders.filter(o=>Number(o.jobCardNo)===Number(row.jobReference));const e=evaluateDispatchRules({source:dispatchSourceReferences(row),orders:sameJob,strictDocument:true});report.rows.push({...row,sameJobOrders:sameJob,orderEvaluation:e});}
await writeFile('output/verified-sales-posting/order-diagnosis.json',JSON.stringify(report,null,2),{mode:0o600});
console.log(JSON.stringify({orders:orders.length,rows:rows.length,jobAbsent:report.rows.filter(r=>r.jobReference&&!r.sameJobOrders.length).length,orderReady:report.rows.filter(r=>r.orderEvaluation.outcome==='READY_TO_POST').map(r=>({voucher:r.voucherNumber,type:r.voucherTypeName,job:r.jobReference,flags:r.orderEvaluation.flags})),examples:report.rows.filter(r=>r.jobReference&&!r.sameJobOrders.length).slice(0,8).map(r=>({voucher:r.voucherNumber,job:r.jobReference,item:r.itemName}))}));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close();}
