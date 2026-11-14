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


const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
try{await client.connect();const db=client.db('parasoffset');const manifest=await db.collection('dispatch_json_imports').findOne({status:'REVIEW_READY'},{sort:{createdAt:-1},projection:{_id:1,companyKey:1,readbackVerified:1}});if(!manifest?.readbackVerified)throw Error('Verified source import required');
const row=await db.collection('dispatch_lines').findOne({detailedSalesImportId:manifest._id,voucherNumber:'POPL/1131/26-27'});if(!row)throw Error('Sample DN not found');
const {lookupCandidatesForLine,listDispatchTransactions}=await import('../../src/lib/dispatch-erp-client.js');const {dispatchSourceReferences}=await import('../../bridge/dispatch-references.mjs');const {evaluateDispatchRules}=await import('../../src/lib/dispatch-rules.mjs');const source=dispatchSourceReferences(row);
const [{orders,jobCards,jobEntries},transactions]=await Promise.all([lookupCandidatesForLine(source),listDispatchTransactions({challanNo:source.challanNo})]);
const evaluation=evaluateDispatchRules({source,orders,jobEntries,transactions,strictDocument:true});
const report={at:new Date(),source:{id:String(row._id),voucher:row.voucherNumber,job:row.jobReference,serial:row.serialReference,item:row.itemName,quantity:row.quantity,description:row.description,evidence:row.detailedJsonMapping?.evidence},evaluation,orders,jobCards,jobEntries,transactions,readOnly:true};
await writeFile('output/verified-sales-posting/sample-readonly.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close()}
