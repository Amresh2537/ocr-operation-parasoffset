// Live diagnosis: Mongo reads and ERP GETs only. No source updates or ERP writes.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
const { listDispatchOrders } = await import('../src/lib/dispatch-erp-client.js');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected company/database.');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const [rows, orders, run] = await Promise.all([
    db.collection('dispatch_lines').find({companyKey,sourcePresent:true,voucherDate:{$gte:'2026-04-01'}},{maxTimeMS:15000,
      projection:Object.fromEntries(['voucherGuid','voucherNumber','voucherTypeName','voucherDate','jobReference','serialReference','itemName','description','quantity','challanNo','overrides','processingState','flags'].map(field=>[field,1]))}).toArray(),
    listDispatchOrders(),
    db.collection('dispatch_push_runs').findOne({_id:`automatic-received:${companyKey}:HISTORY`}),
  ]);
  const sources = rows.map(row=>dispatchSourceReferences(row));
  const missing = sources.filter(r=>r.flags?.some(f=>f.code==='missing_dispatch_order'));
  const job = r=>Number(String(r.overrides?.values?.jobCardNo||r.jobReference||'').match(/\d+/)?.[0]);
  const orderJobs = new Set(orders.map(o=>Number(o.jobCardNo)));
  const missingJob = missing.filter(r=>!job(r)), absent = missing.filter(r=>job(r)&&!orderJobs.has(job(r))), present = missing.filter(r=>job(r)&&orderJobs.has(job(r)));
  const summary = r=>({id:String(r._id),invoice:r.voucherNumber,type:r.voucherTypeName,job:r.jobReference,item:r.itemName,quantity:r.quantity,challan:r.challanNo,state:r.processingState,flags:r.flags,
    sameJobOrders:orders.filter(o=>Number(o.jobCardNo)===job(r)).map(o=>({id:o.id,item:o.itemName,pending:o.pendingQty})),
    queuePosition:run?.queue.findIndex(q=>q.voucherGuid===r.voucherGuid)});
  const flags={}; for(const r of sources)for(const f of (r.flags||[]).filter(f=>['block','technical'].includes(f.severity)))flags[f.code]=(flags[f.code]||0)+1;
  const pending=run?.queue.slice(run.cursor)||[];
  const report={at:new Date(),readOnly:true,erpWrites:0,sourceRows:rows.length,erpOrders:orders.length,
    run:run&&{cursor:run.cursor,total:run.queue.length,totals:run.totals,updatedAt:run.updatedAt,current:run.queue[run.cursor],remainingDeliveryNotes:pending.filter(q=>/delivery|^dn$/i.test(q.voucherTypeName)).length,remainingInvoices:pending.filter(q=>!/delivery|^dn$/i.test(q.voucherTypeName)).length},
    flags,missingOrder:{total:missing.length,noPrintedJob:missingJob.length,printedJobAbsentInErp:absent.length,jobExistsButUnresolved:present.length},
    ready:sources.filter(r=>r.processingState==='READY_TO_POST').map(summary),
    examples:{noJob:missingJob.slice(0,3).map(summary),absent:absent.slice(0,3).map(summary),unresolved:present.slice(0,3).map(summary)}};
  await writeFile('output/dispatch-automatic/push-diagnosis.json',JSON.stringify(report,null,2),{mode:0o600});
  console.log(JSON.stringify(report,null,2));
}catch(error){console.error(JSON.stringify({name:error.name,code:error.code||null}));process.exitCode=1;}finally{await client.close();}
