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



const mode=process.argv[2]||'inspect';
if(!['inspect','approve','push'].includes(mode))throw Error('Use inspect, approve or push');
const lane=process.argv[3]||'ALL';
const partition=Number(process.argv[4]||0);
if(!['ALL','DN','INVOICE','INDEPENDENT'].includes(lane)||!Number.isInteger(partition)||partition<0||partition>2)throw Error('Invalid lane/partition');
if(lane==='INDEPENDENT'&&mode!=='approve')throw Error('INDEPENDENT is an approval-only scope');
const independentIds=new Set(['6af70998a7c8cc6c8aee7bfe','6af70998a7c8cc6c8aee7bff','6af70998a7c8cc6c8aee7c00','6af70998a7c8cc6c8aee7c03']);
const reportName=lane==='ALL'?mode:`${mode}-${lane}-${partition}`;
const dir='output/verified-sales-posting';
const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:8,serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
const report={startedAt:new Date(),mode,results:[]};
try {
 await client.connect();const db=client.db(process.env.MONGODB_DB);
 if(db.databaseName!=='parasoffset')throw Error('Unexpected database');
 const manifest=await db.collection('dispatch_json_imports').findOne({readbackVerified:true},{sort:{createdAt:-1},projection:{companyKey:1,status:1}});
 if(!manifest)throw Error('Verified import missing');
 const expected=String(process.env.TALLY_COMPANY_NAME||'').trim().toLowerCase().replace(/\s+/g,' ');
 if(manifest.companyKey!==expected)throw Error('Company differs');
 const scope={companyKey:expected,detailedSalesImportId:manifest._id,sourcePresent:true};
 let rows=await db.collection('dispatch_lines').find(scope).toArray();
 const {dispatchReviewSummary}=await import('../src/lib/dispatch-review-summary.mjs');
 const sourceBlocks=row=>dispatchReviewSummary(row).reasons.filter(r=>['Missing source detail','Ambiguous allocation','Source confirmation'].includes(r.category));
 const groups=new Map();for(const row of rows){if(!groups.has(row.voucherGuid))groups.set(row.voucherGuid,[]);groups.get(row.voucherGuid).push(row);}
 const eligible=[...groups].filter(([,items])=>items.some(r=>r.quantityRole==='physical_item'&&!sourceBlocks(r).length)).map(([guid])=>guid);
 report.importId=manifest._id;report.rows=rows.length;report.eligibleVouchers=eligible.length;report.eligibleRows=rows.filter(r=>eligible.includes(r.voucherGuid)).length;
 report.writesEnabled=String(process.env.DISPATCH_WRITE_ENABLED).toLowerCase()==='true';
 report.policy=await db.collection('dispatch_settings').findOne({_id:'received-automation'},{projection:{enabled:1,companyKey:1}});
 report.sourceBlocked=rows.filter(r=>r.quantityRole!=='charge_only'&&sourceBlocks(r).length).map(r=>({id:String(r._id),voucher:r.voucherNumber,date:r.voucherDate,type:r.voucherTypeName,party:r.partyName,item:r.itemName,job:r.jobReference,serial:r.serialReference,quantity:r.quantity,unit:r.unit,challan:r.challanNo,reasons:sourceBlocks(r)}));
 if(mode==='approve'){
  const targets=rows.filter(r=>eligible.includes(r.voucherGuid)&&r.reviewHold?.importId===manifest._id&&(r.quantityRole==='charge_only'||!sourceBlocks(r).length)
    &&(lane!=='INDEPENDENT'||independentIds.has(String(r._id))));
  if(lane==='INDEPENDENT'&&targets.some(r=>r.quantityRole!=='physical_item'||r.linkedDnNos||!['2178/2026-27','2239/2026-27'].includes(r.voucherNumber)))throw Error('Independent approval scope differs');
  await writeFile(`${dir}/approval-before-${Date.now()}.json`,JSON.stringify(targets,null,2),{mode:0o600});
  const now=new Date(),actor={type:'user',userId:'explicit-user-sep-oct-posting-2026-11-14'};
  let approved=0;
  for(const row of targets){
   if(row.attemptId||['POSTING','VERIFICATION_REQUIRED','POSTED','ALREADY_RECORDED'].includes(row.processingState))continue;
   const result=await db.collection('dispatch_lines').updateOne({_id:row._id,version:row.version,'reviewHold.importId':manifest._id,attemptId:{$in:[null]}},{$unset:{reviewHold:''},$set:{postingApproval:{at:now,actor,importId:manifest._id,reason:'User explicitly requested matching and ERP posting of September/October source.'},updatedAt:now},$inc:{version:1},$push:{events:{at:now,state:row.processingState,actor,message:'Explicit posting approval recorded; source fields unchanged; fresh ERP checks required.'}}});
   approved+=result.modifiedCount;
  }
  for(const guid of new Set(targets.map(r=>r.voucherGuid))){
   const remaining=await db.collection('dispatch_lines').countDocuments({companyKey:expected,voucherGuid:guid,sourcePresent:true,reviewHold:{$exists:true}});
   if(!remaining)await db.collection('dispatch_documents').updateOne({companyKey:expected,voucherGuid:guid,'reviewHold.importId':manifest._id},{$unset:{reviewHold:''},$set:{postingApproval:{at:now,actor,importId:manifest._id},updatedAt:now}});
  }
  report.approved=approved;
 }
 if(mode==='push'){
  if(!report.writesEnabled)throw Error('DISPATCH_WRITE_ENABLED is false');
  const {startReceivedPush,stepReceivedPush}=await import('../src/lib/dispatch-received-push.js');
  const selected=eligible.filter(guid=>lane==='ALL'||groups.get(guid).some(row=>/delivery|^dn$/i.test(row.voucherTypeName)===(lane==='DN')))
    .sort().filter((_,index)=>lane==='ALL'||index%3===partition);
  const key=`user-approved-sep-oct-2026-11-14:${lane}:${partition}`;
  let run=await startReceivedPush(db,{type:'user',userId:'explicit-user-sep-oct-posting-2026-11-14'},{key,scope:{companyKey:expected,voucherGuid:{$in:selected},quantityRole:'physical_item'}});
  report.run=run;console.log(JSON.stringify({stage:'start',run}));
  while(run.status==='RUNNING'){
   run=await stepReceivedPush(db,run.runId,key);report.run=run;report.results.push(run.lastResult);
   await writeFile(`${dir}/${reportName}-result.json`,JSON.stringify(report,null,2));
   console.log(JSON.stringify({stage:'voucher',processed:run.processedVouchers,total:run.totalVouchers,totals:run.totals,result:run.lastResult}));
  }
 }
 rows=await db.collection('dispatch_lines').find(scope).toArray();
 report.states={};report.flags={};for(const row of rows){report.states[row.processingState]=(report.states[row.processingState]||0)+1;for(const f of row.flags||[])if(['block','technical'].includes(f.severity))report.flags[f.code]=(report.flags[f.code]||0)+1;}
 report.erpBlocked=rows.filter(r=>r.quantityRole!=='charge_only'&&!sourceBlocks(r).length&&!['POSTED','ALREADY_RECORDED'].includes(r.processingState)).map(r=>({id:String(r._id),voucher:r.voucherNumber,date:r.voucherDate,type:r.voucherTypeName,party:r.partyName,item:r.itemName,job:r.jobReference,serial:r.serialReference,quantity:r.quantity,unit:r.unit,challan:r.challanNo,state:r.processingState,hold:Boolean(r.reviewHold),flags:r.flags,candidates:(r.candidateOrders||[]).filter(o=>Number(o.jobCardNo)===Number(r.jobReference)),fmsEntries:r.fmsEntryLookup,context:r.invoiceContext,evidence:r.detailedJsonMapping?.evidence}));
 report.completed=rows.filter(r=>['POSTED','ALREADY_RECORDED'].includes(r.processingState)).map(r=>({voucher:r.voucherNumber,type:r.voucherTypeName,state:r.processingState,id:r.erpTransactionId,verifiedAt:r.verifiedAt}));
 report.finishedAt=new Date();await writeFile(`${dir}/${reportName}-result.json`,JSON.stringify(report,null,2),{mode:0o600});
 console.log(JSON.stringify({mode,rows:report.rows,eligibleVouchers:report.eligibleVouchers,eligibleRows:report.eligibleRows,sourceBlocked:report.sourceBlocked.length,erpBlocked:report.erpBlocked.length,approved:report.approved,writesEnabled:report.writesEnabled,policy:report.policy,states:report.states,flags:report.flags,run:report.run}));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.replace(/mongodb(?:\+srv)?:\/\/\S+/g,'[redacted]')}));process.exitCode=1;}finally{await client.close();}
