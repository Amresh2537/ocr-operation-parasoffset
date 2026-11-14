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
try {
 await client.connect();const db=client.db(process.env.MONGODB_DB);if(db.databaseName!=='parasoffset')throw Error('Database differs');
 const manifest=await db.collection('dispatch_json_imports').findOne({readbackVerified:true},{sort:{createdAt:-1},projection:{companyKey:1}});
 const {listDispatchTransactions,listDispatchOrders}=await import('../src/lib/dispatch-erp-client.js');
 const [rows,transactions,orders,runs]=await Promise.all([
  db.collection('dispatch_lines').find({detailedSalesImportId:manifest._id,sourcePresent:true},{projection:{voucherNumber:1,voucherDate:1,voucherTypeName:1,voucherGuid:1,quantityRole:1,itemName:1,description:1,partyName:1,jobReference:1,serialReference:1,quantity:1,unit:1,challanNo:1,linkedDnNos:1,processingState:1,erpTransactionId:1,verifiedAt:1,reviewHold:1,postingApproval:1,flags:1,invoiceContext:1,detailedJsonMapping:1,attemptId:1,lastTechnicalError:1,proposedPayloads:1}}).sort({voucherDate:1,voucherNumber:1}).toArray(),
  listDispatchTransactions(),listDispatchOrders(),
  db.collection('dispatch_push_runs').find({_id:{$regex:'^user-approved-(?:independent-)?sep-oct-2026-11-14'}} ,{projection:{runId:1,status:1,cursor:1,totals:1,updatedAt:1}}).toArray(),
 ]);
 const {dispatchReviewSummary}=await import('../src/lib/dispatch-review-summary.mjs');
 const done=r=>['POSTED','ALREADY_RECORDED'].includes(r.processingState);
 const stateCounts={},flagCounts={};for(const row of rows){stateCounts[row.processingState]=(stateCounts[row.processingState]||0)+1;if(row.quantityRole!=='charge_only')for(const f of row.flags||[])if(['block','technical'].includes(f.severity))flagCounts[f.code]=(flagCounts[f.code]||0)+1;}
 const accounting=rows.filter(r=>r.quantityRole==='accounting_only');
 const physical=rows.filter(r=>r.quantityRole==='physical_item');
 const {transactionMatchesPayload}=await import('../src/lib/dispatch-rules.mjs');
 for(const row of physical.filter(r=>r.processingState==='POSTED')){
  if(!row.proposedPayloads?.length||!row.proposedPayloads.every(payload=>transactions.some(tx=>String(tx.id)===String(row.erpTransactionId)&&transactionMatchesPayload(tx,payload,{strictDocument:true}))))throw Error(`Independent fresh ERP verification failed for ${row.voucherNumber}`);
 }
 const pending=physical.filter(r=>!done(r));
 const report={at:new Date(),importId:manifest._id,scope:'2026-09-01 through 2026-10-31',rows:rows.length,
  states:stateCounts,approvedRows:rows.filter(r=>r.postingApproval).length,
  newlyPosted:physical.filter(r=>r.processingState==='POSTED').length,
  independentFreshPostedVerification:true,
  verifiedExistingPhysicalLines:physical.filter(r=>r.processingState==='ALREADY_RECORDED').length,
  pendingPhysicalLines:pending.length,chargeContextRows:rows.filter(r=>r.quantityRole==='charge_only').length,
  accountingSourceMissing:accounting.length,accountingInvoicesFoundInErp:accounting.filter(r=>r.voucherNumber&&transactions.some(t=>t.invoiceNo===r.voucherNumber)).length,
  erpTransactionCount:transactions.length,erpOrderCount:orders.length,flagCounts,runs,
  completed:physical.filter(done).map(r=>({voucher:r.voucherNumber,type:r.voucherTypeName,id:r.erpTransactionId,state:r.processingState,verifiedAt:r.verifiedAt,job:r.jobReference,quantity:r.quantity})),
  pending:pending.map(r=>{
   const invoice=/delivery|^dn$/i.test(r.voucherTypeName)?r.invoiceContext?.invoiceNumber:r.voucherNumber;
   const dn=/delivery|^dn$/i.test(r.voucherTypeName)?r.voucherNumber:r.invoiceContext?.challanNumbers?.[0];
   const existing=transactions.filter(t=>t.invoiceNo===invoice&&t.dnNo===dn);
   const sameJobOrders=orders.filter(o=>Number(o.jobCardNo)===Number(r.jobReference));
   const reasons=dispatchReviewSummary(r).reasons.filter(x=>x.category!=='ERP match pending'&&x.category!=='Awaiting your approval');
   return {id:String(r._id),voucher:r.voucherNumber,date:r.voucherDate,type:r.voucherTypeName,party:r.partyName,item:r.itemName,description:r.description,job:r.jobReference,serial:r.serialReference,quantity:r.quantity,unit:r.unit,challan:r.challanNo,state:r.processingState,reviewHold:Boolean(r.reviewHold),reasons,flags:r.flags,sourceEvidence:r.detailedJsonMapping?.evidence,
    sameJobOrders:sameJobOrders.map(o=>({id:o.id,job:o.jobCardNo,item:o.itemName,party:o.partyName,pending:o.pendingQty,total:o.orderQty})),
    existingDocumentTransactions:existing.map(t=>({id:t.id,job:t.jobCardNo,item:t.itemName,quantity:t.dispatchQty,date:t.dispatchDate,invoice:t.invoiceNo,dn:t.dnNo,challan:t.challanNo})),
    sameJobQuantityElsewhere:transactions.filter(t=>Number(t.jobCardNo)===Number(r.jobReference)&&Number(t.dispatchQty)===Number(r.quantity)&&!existing.includes(t)).map(t=>({id:t.id,invoice:t.invoiceNo,dn:t.dnNo,challan:t.challanNo,item:t.itemName})),
   };
  }),
  missingSource:accounting.map(r=>({id:String(r._id),voucher:r.voucherNumber,date:r.voucherDate,party:r.partyName,missing:dispatchReviewSummary(r).source.filter(f=>f.required&&!f.available).map(f=>f.label),erpInvoiceTransactions:transactions.filter(t=>r.voucherNumber&&t.invoiceNo===r.voucherNumber).map(t=>({id:t.id,job:t.jobCardNo,item:t.itemName,quantity:t.dispatchQty,challan:t.challanNo,dn:t.dnNo,party:t.partyName}))})),
 };
 await writeFile('output/verified-sales-posting/final-status.json',JSON.stringify(report,null,2),{mode:0o600});
 const cell=v=>String(v??'').replaceAll('|','/').replace(/\r?\n/g,'; ');
 const lines=['# September–October ERP status','',`Verified: ${new Date(report.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST`,'',
  `New physical lines posted in this operation: **${report.newlyPosted}**. Existing physical lines verified in ERP: **${report.verifiedExistingPhysicalLines}**. These counts are distinct.`,
  '',`Source posting approval recorded: ${report.approvedRows} rows. Pending physical lines: ${report.pendingPhysicalLines}. Accounting/incomplete records missing original item details: ${report.accountingSourceMissing}. Charge context rows excluded from physical dispatch: ${report.chargeContextRows}.`,
  '',`Of the ${report.accountingSourceMissing} accounting records, ${report.accountingInvoicesFoundInErp} have invoice-number matches in ERP. This alone does not verify missing source items, quantities or allocations, and no duplicate dispatch was created for them.`,
  '', 'The source DN (for example POPL/1132/26-27) was incorrectly used to look up the numeric ERP challan (1275). The application now verifies the existing invoice, DN, JOB, product codes, party and quantity through fresh document lookups. Delivery dates must agree for a DN; an invoice may follow its recorded delivery. Source fields and quantities are preserved. Approved independent physical items on standalone invoices can now post while an unresolved sibling stays held; linked-DN invoices still require a complete verified allocation.',
  '', '## Confirmations needed now','',
  '- 2053/2026-27 / POPL/1134/26-27: source JOB 1121; ERP transaction 2991 JOB 1221. Confirm the correct JOB.',
  '- 2060/2026-27: quantity 3,100, printed JOBs 1216 and 1053. ERP already contains transaction 3000 under JOB 1216. Confirm which printed JOB applies; do not send a second dispatch.',
  '- 2178/2026-27 and 2239/2026-27: JOB 859 BOX/TRAY quantities require set/component allocation. Confirm whether each component gets the full 2,700 / 3,657 or specify a split.',
  '- 2168/2026-27: confirm JOB 1307 / 1306 allocation. 2406/2026-27: confirm printed JOB 1430.',
  '- 2058/2026-27 and 2064/2026-27: source product codes end with VPKO734 / VPKO554; ERP has VPKO7347 / VPKO5548. Supply or confirm the complete printed codes.',
  '- September: provide original item-wise invoices or delivery challans with product, physical quantity, unit and DN/challan. Copied October register fields cannot establish September dispatch.',
  '', '## Verified ERP entries — new and existing','', '| Source document | Type | State | JOB | Quantity | ERP transaction |','| --- | --- | --- | ---: | ---: | ---: |',
  ...report.completed.map(r=>`| ${cell(r.voucher)} | ${cell(r.type)} | ${cell(r.state)} | ${cell(r.job)} | ${cell(r.quantity)} | ${cell(r.id)} |`),
  '', '## Pending physical lines — exact source and ERP evidence','', '| Source document | JOB / S.No | Qty | Current reason | ERP document evidence | Same-JOB orders |','| --- | --- | ---: | --- | --- | --- |',
  ...report.pending.map(r=>`| ${cell(r.voucher)} | ${cell(r.job)} / ${cell(r.serial)} | ${cell(r.quantity)} | ${cell(r.reasons.map(x=>x.reason).join(' '))} | ${cell(r.existingDocumentTransactions.map(t=>`TX ${t.id}: JOB ${t.job}, qty ${t.quantity}, ${t.item}, challan ${t.challan}`).join('; ')||'No exact invoice + DN transaction found')} | ${cell(r.sameJobOrders.map(o=>`${o.id}: ${o.item}; pending ${o.pending}, total ${o.total}`).join('; ')||'No dispatch order for printed JOB')} |`),
  '', '## Accounting records — exact missing source fields','', '| Invoice | Date | Buyer | Required source fields missing | ERP invoice-number evidence |','| --- | --- | --- | --- | --- |',
  ...report.missingSource.map(r=>`| ${cell(r.voucher)||'(missing number)'} | ${cell(r.date)} | ${cell(r.party)} | ${cell(r.missing.join(', '))} | ${cell(r.erpInvoiceTransactions.map(t=>`TX ${t.id}: JOB ${t.job}, qty ${t.quantity}, ${t.item}`).join('; ')||'No invoice-number match')} |`),
 ];
 await writeFile('output/verified-sales-posting/README.md',lines.join('\n')+'\n');
 console.log(JSON.stringify({...report,completed:report.completed.length,pending:report.pending.length,missingSource:report.missingSource.length}));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close();}
