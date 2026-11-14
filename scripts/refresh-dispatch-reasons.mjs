import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
const { listDispatchOrders, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected company/database.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 6, serverSelectionTimeoutMS: 10000 });
const key = value => String(value || '').trim().toLowerCase();
try {
  await client.connect(); const db = client.db('parasoffset');
  const projection = Object.fromEntries(['companyKey','voucherNumber','voucherDate','voucherTypeName','quantityRole','detailedSalesImportId','itemName','description','partyName','jobReference','serialReference','quantity','unit','challanNo','physicalUnit','processingState','reviewHold','invoiceContext','detailedJsonMapping','overrides','flags','lastTechnicalError','erpTransactionId','existingDispatch','verifiedAt','evaluatedAt','version'].map(field => [field,1]));
  const [rows,transactions,orders] = await Promise.all([
    db.collection('dispatch_lines').find({ companyKey, sourcePresent: true, voucherDate: { $gte: '2026-04-01', $lte: new Date(Date.now()+330*60000).toISOString().slice(0,10) } }, { projection }).toArray(),
    listDispatchTransactions(), listDispatchOrders(),
  ]);
  const invoices = new Map(), dns = new Map(), jobs = new Map();
  const add = (map,k,value) => { if (!k) return; if (!map.has(k)) map.set(k,[]); map.get(k).push(value); };
  for (const tx of transactions) { add(invoices,key(tx.invoiceNo),tx); add(dns,key(tx.dnNo),tx); }
  for (const order of orders) add(jobs,String(Number(order.jobCardNo)),order);
  const now = new Date(); const entries = [], operations = [];
  for (const row of rows) {
    const delivery = /delivery|^dn$/i.test(row.voucherTypeName || '');
    const candidates = (delivery ? dns : invoices).get(key(row.voucherNumber)) || [];
    const existingDocumentCandidates = candidates.slice(0,20).map(tx => Object.fromEntries(['id','invoiceNo','dnNo','jobCardNo','itemName','dispatchQty','challanNo','dispatchDate'].map(field => [field,tx[field]])));
    const job = row.overrides?.values?.jobCardNo || row.jobReference;
    const erpOrderEvidence = { at:now,jobReference:job || '',orders:(jobs.get(String(Number(job))) || []).slice(0,10).map(order => Object.fromEntries(['id','itemName','jobCardNo','partyName','pendingQty','orderQty'].map(field => [field,order[field]]))) };
    const postingStatus = { ...dispatchPostingStatus({...row,existingDocumentCandidates,erpOrderEvidence}), checkedAt:now,sourceVersion:Number(row.version||0) };
    operations.push({updateOne:{filter:{_id:row._id,processingState:row.processingState,version:row.version===undefined?{$exists:false}:row.version},update:{$set:{postingStatus,existingDocumentCandidates,erpOrderEvidence}}}});
    entries.push({id:String(row._id),invoice:row.voucherNumber,date:row.voucherDate,type:row.voucherTypeName,party:row.partyName,item:row.itemName,job,quantity:row.quantity,unit:row.unit||row.physicalUnit,...postingStatus});
  }
  let updated=0; for(let i=0;i<operations.length;i+=100){const result=await db.collection('dispatch_lines').bulkWrite(operations.slice(i,i+100),{ordered:false});updated+=result.modifiedCount;}
  const counts={};for(const entry of entries)counts[entry.state]=(counts[entry.state]||0)+1;
  const report={at:now,companyKey,rows:rows.length,updated,erpReadOnly:true,erpOrders:orders.length,erpTransactions:transactions.length,statuses:counts,entries};
  await writeFile('output/dispatch-automatic/entry-reasons.json',JSON.stringify(report,null,2),{mode:0o600});
  const cell=value=>String(value??'').replaceAll('|','/').replace(/\r?\n/g,'; ');
  const table=['# Dispatch entry reasons','',`Fresh ERP evidence read: ${now.toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST`,'',
    'Automatic matching and posting is enabled for the configured Paras company. Matched records proceed; unresolved records remain saved with the reason and correction below.','',
    '| Invoice / DN | Date | JOB | Product | Qty | Unit | Status | Why not pushed / ERP result | Missing fields | What to fix |',
    '| --- | --- | --- | --- | ---: | --- | --- | --- | --- | --- |',
    ...entries.map(e=>`| ${cell(e.invoice)||`Number missing (${e.id.slice(-6)})`} | ${cell(e.date)} | ${cell(e.job)} | ${cell(e.item)} | ${cell(e.quantity)} | ${cell(e.unit)} | ${cell(e.state)} | ${cell(e.blockers.length?e.blockers.map(b=>b.reason).join('; '):e.reason)} | ${cell(e.missingFields.join(', '))} | ${cell(e.blockers.length?[...new Set(e.blockers.map(b=>b.action))].join('; '):e.action)} |`),
  ];
  await writeFile('output/dispatch-automatic/ENTRY-REASONS.md',table.join('\n')+'\n');
  console.log(JSON.stringify({...report,entries:entries.length}));
}catch(error){console.error(JSON.stringify({name:error.name,code:error.code||null}));process.exitCode=1;}finally{await client.close();}
