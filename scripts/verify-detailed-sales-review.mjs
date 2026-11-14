// Independent readback/finalization for resumable source-only review imports.
import { readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { verifyDetailedSalesSource } from '../src/lib/detailed-sales-source.mjs';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';
process.loadEnvFile('.env.local');
const bytes=await readFile(process.argv[2]),sha256=createHash('sha256').update(bytes).digest('hex'),importId=`detailed-sales:${sha256}`;
const input=JSON.parse(bytes),verified=verifyDetailedSalesSource(input);
if(verified.errors.length||process.env.MONGODB_DB!=='parasoffset')throw Error('Validation/destination differs.');
const c=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
try{
 await c.connect();const db=c.db('parasoffset');
 const record=await db.collection('dispatch_json_imports').findOne({_id:importId},{projection:{summary:1,companyKey:1,completedDocuments:1}});
 assert(record,'Import manifest missing');
 const docs=await db.collection('dispatch_documents').find({detailedSalesImportId:importId},{projection:{voucherNumber:1,voucherDate:1,voucherTypeName:1,voucherGuid:1,companyKey:1,detailedSalesRecordId:1,invoiceContext:1,'source.detailedJson.originalInvoice':1,lines:1,reportOnly:1,reviewHold:1}}).toArray();
 const rows=await db.collection('dispatch_lines').find({detailedSalesImportId:importId,sourcePresent:true},{projection:{voucherNumber:1,voucherDate:1,voucherTypeName:1,voucherGuid:1,partyName:1,description:1,sourceLineIndex:1,jobReference:1,serialReference:1,lotReference:1,poNumber:1,challanNo:1,linkedDnNos:1,itemName:1,quantity:1,unit:1,rate:1,amount:1,quantityRole:1,physicalQuantity:1,physicalQuantityCandidate:1,physicalUnit:1,invoiceContext:1,detailedJsonMapping:1,reportOnly:1,reviewHold:1,processingState:1,attemptId:1,erpTransactionId:1}}).toArray();
 assert(docs.length===record.completedDocuments,'Document count differs');assert(rows.length===record.summary.reviewRequiredLines,'Row count differs');
 let checkedInvoices=0,checkedItems=0,checkedAccounting=0;
 for(const {invoice,context,mappings}of verified.invoices){
  const matches=docs.filter(d=>d.detailedSalesRecordId===invoice.record_id&&!/delivery|^dn$/i.test(d.voucherTypeName));assert(matches.length===1,`Invoice identity differs: ${invoice.record_id}`);
  const doc=matches[0];assert(doc.companyKey===record.companyKey&&doc.voucherNumber===(invoice.invoice_number||'')&&doc.voucherDate===invoice.invoice_date,`Company/date/number differs: ${invoice.record_id}`);
  assert(same(doc.invoiceContext,context),`Invoice context differs: ${invoice.record_id}`);
  assert(same(doc.source.detailedJson.originalInvoice,invoice),`Original invoice differs: ${invoice.record_id}`);
  const itemRows=rows.filter(r=>r.voucherGuid===doc.voucherGuid).sort((a,b)=>a.sourceLineIndex-b.sourceLineIndex);
  assert(itemRows.length===(invoice.items.length||1),`Line count differs: ${invoice.record_id}`);
  if(!invoice.items.length){assert(itemRows[0].quantityRole==='accounting_only'&&itemRows[0].quantity===null,`Accounting record became physical quantity: ${invoice.record_id}`);checkedAccounting++;}
  for(const [index,item]of invoice.items.entries()){
   const row=itemRows[index],line=doc.lines[index],mapping=mappings[index];
   for(const [field,value]of Object.entries({itemName:item.description,description:(item.description_lines||[]).map(l=>l.text).join('\n'),quantity:item.quantity??null,unit:item.unit||'',rate:item.rate??null,amount:item.amount??null,quantityRole:mapping.fields.quantityRole,physicalQuantity:mapping.fields.physicalQuantity,physicalQuantityCandidate:mapping.fields.physicalQuantityCandidate})){
    assert(same(row[field],value),`Row source differs: ${invoice.invoice_number}/${index}/${field}`);
    assert(same(line[field],value),`Document line source differs: ${invoice.invoice_number}/${index}/${field}`);
   }
   for(const [field,value]of Object.entries(mapping.fields))if(value!==''&&value!==undefined)assert(same(row[field],value),`Mapped reference differs: ${invoice.invoice_number}/${index}/${field}`);
   if(mapping.evidence.allocationRequired)assert(!row.jobReference||mapping.evidence.explicitJobNumbers.length===1,`Ambiguous JOB selected: ${invoice.invoice_number}/${index}`);
   assert(row.detailedJsonMapping.sha256===sha256&&same(row.detailedJsonMapping.evidence,mapping.evidence),`Mapping evidence differs: ${invoice.invoice_number}/${index}`);
   if(row.quantityRole==='charge_only')assert(row.physicalQuantity===null,`Charge counted physically: ${invoice.invoice_number}/${index}`);
   checkedItems++;
  }
  checkedInvoices++;
 }
 for(const row of rows){assert(row.reportOnly===true&&row.reviewHold?.importId===importId,`Review hold missing: ${row._id}`);assert(!row.attemptId&&!row.erpTransactionId&&row.processingState==='REVIEW_REQUIRED',`Unexpected ERP write state: ${row._id}`);}
 const duplicates=await db.collection('dispatch_documents').aggregate([{$match:{companyKey:record.companyKey,voucherDate:{$gte:'2026-09-01',$lte:'2026-10-31'},voucherNumber:{$in:verified.invoices.map(v=>v.invoice.invoice_number).filter(Boolean)},voucherTypeName:{$not:/delivery|^dn$/i}}},{$group:{_id:{company:'$companyKey',number:'$voucherNumber',date:'$voucherDate'},n:{$sum:1}}},{$match:{n:{$gt:1}}}]).toArray();
 assert(!duplicates.length,'Duplicate invoice identities found');
 const missingFields={},reviewReasons={};for(const row of rows){const review=dispatchReviewSummary(row);for(const f of review.source.filter(f=>!f.available))missingFields[f.label]=(missingFields[f.label]||0)+1;for(const category of new Set(review.reasons.map(r=>r.category)))reviewReasons[category]=(reviewReasons[category]||0)+1;}
 const report={...record.summary,missingFields,reviewReasons,readbackVerified:true,checkedInvoices,checkedItems,checkedAccounting,duplicateInvoiceIdentities:0,verifiedReviewRows:rows.length,finishedAt:new Date(),backup:`output/sales-sep-oct-review/before-${sha256.slice(0,12)}.json`,erpWrites:0};
 await db.collection('dispatch_json_imports').updateOne({_id:importId},{$set:{status:'REVIEW_READY',readbackVerified:true,summary:report,updatedAt:new Date()}});
 await writeFile('output/sales-sep-oct-review/result.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}catch(e){console.error(JSON.stringify({error:e.name,code:e.code,message:e.message}));process.exitCode=1;}finally{await c.close();}
