// Source-only September/October mapping. This script imports no ERP client.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { MongoClient, ObjectId } from 'mongodb';
import { verifyDetailedSalesSource, salesPeriod, inSalesPeriod } from '../src/lib/detailed-sales-source.mjs';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';

for (const file of ['.env.local','.env']) if (existsSync(file)) process.loadEnvFile(file);
const filename = process.argv[2];
if (!filename || process.env.MONGODB_DB !== 'parasoffset') throw Error('Source JSON and parasoffset destination required.');
const bytes=await readFile(filename), input=JSON.parse(bytes), sha256=createHash('sha256').update(bytes).digest('hex');
const verified=verifyDetailedSalesSource(input);
if(verified.errors.length) throw Error(`Source validation failed: ${verified.errors.slice(0,8).join('; ')}`);
const apply=process.argv.includes('--apply'), importId=`detailed-sales:${sha256}`, directory='output/sales-sep-oct-review';
await mkdir(directory,{recursive:true});
const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:4,serverSelectionTimeoutMS:10000,socketTimeoutMS:45000});
const nonempty = object => Object.fromEntries(Object.entries(object).filter(([,v])=>v!==undefined&&v!==null&&v!==''));
const normalize=value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
const protectedRow=row=>Boolean(row.attemptId||row.erpTransactionId||['POSTING','POSTED','ALREADY_RECORDED','VERIFICATION_REQUIRED','SOURCE_CHANGED_AFTER_POST'].includes(row.processingState));
try {
 await client.connect();const db=client.db('parasoffset');
 const policy=await db.collection('dispatch_settings').findOne({_id:'received-automation'});
 if(!policy?.companyKey || policy.enabled) throw Error('Posting must be paused before source mapping.');
 const companyKey=policy.companyKey;
 const company=await db.collection('dispatch_documents').findOne({companyKey},{projection:{company:1}});
 if(!normalize(company?.company).includes('paras offset')||!normalize(company.company).includes('kundli')) throw Error('Company mapping differs.');
 const existingImport=await db.collection('dispatch_json_imports').findOne({_id:importId});
 if(existingImport?.status==='REVIEW_READY') {console.log(JSON.stringify({alreadyImported:true,...existingImport.summary}));process.exitCode=0;} else {
 const periodScope={companyKey,voucherDate:{$gte:salesPeriod.from,$lte:salesPeriod.to}};
 const documents=await db.collection('dispatch_documents').find(periodScope).toArray();
 const rows=await db.collection('dispatch_lines').find({...periodScope,sourcePresent:true}).toArray();
 const report={at:new Date(),database:'parasoffset',companyKey,sourceFile:filename.split(/[\\/]/).pop(),sha256,importId,period:salesPeriod,
  verificationBasis:verified.verificationBasis,sourceValidationErrors:0,sourceWarnings:verified.warnings,sourceRecords:verified.invoices.length,
  existingInvoices:0,newInvoices:0,incompleteRecords:0,updatedInvoices:0,updatedLines:0,newReviewLines:0,chargeLines:0,physicalItemLines:0,
  sourceDnVerifiedInvoices:0,linkedDnMappedLines:0,protectedSkipped:[],excludedOutOfPeriod:(input.excluded_out_of_period_records||[]).length,
  undatedFragments:(input.undated_source_fragments||[]).length,sourceQualityIssues:input.source_quality_issues||[],erpWrites:0,postingApprovalRequired:true};
 const now=new Date(),docOps=[],rowOps=[],expectedDocs=[],expectedRows=[],invoiceLinks=new Map();
 for(const {invoice,context,mappings} of verified.invoices) {
  const matches=invoice.invoice_number?documents.filter(d=>d.voucherNumber===invoice.invoice_number&&d.voucherDate===invoice.invoice_date&&!/delivery|^dn$/i.test(d.voucherTypeName)):documents.filter(d=>d.detailedSalesRecordId===invoice.record_id);
  if(matches.length>1) throw Error(`Ambiguous existing invoice identity: ${invoice.invoice_number}`);
  let document=matches[0];
  const existingRows=document?rows.filter(r=>r.voucherGuid===document.voucherGuid):[];
  if(existingRows.some(protectedRow)||document?.writeLock?.expiresAt>now){report.protectedSkipped.push({invoice:invoice.invoice_number,reason:'Protected ERP attempt or active write lock.'});continue;}
  if(document)report.existingInvoices++;else if(invoice.invoice_number)report.newInvoices++;
  if(!invoice.invoice_number)report.incompleteRecords++;
  const guid=document?.voucherGuid||`detailed-sales:${createHash('sha256').update(JSON.stringify([companyKey,invoice.invoice_date,invoice.invoice_number||`${invoice.source_file}:${invoice.record_id}`])).digest('hex')}`;
  const base={companyKey,company:company.company,voucherGuid:guid,voucherNumber:invoice.invoice_number||'',voucherDate:invoice.invoice_date,
    voucherTypeName:document?.voucherTypeName||invoice.document_type||(invoice.items.length?'GST SALE':'Sales source review'),
    partyName:invoice.buyer||document?.partyName||'',sourcePresent:true};
  const hold=document?.reviewHold?.importId===importId?document.reviewHold:{importId,reason:'Review detailed September/October source before explicit posting approval.',previousSyncMode:document?.syncMode||'BACKFILL',previousReportOnly:document?.reportOnly??true,at:now};
  const mappingStamp={sha256,fileName:report.sourceFile,at:now};
  const invoiceSource={...document?.source,invoice:{...document?.source?.invoice,...nonempty({buyerName:invoice.buyer,consigneeName:invoice.consignee,buyerGstin:invoice.buyer_gstin,poNumber:invoice.po_reference,paymentTerms:invoice.payment_terms,invoiceTotal:invoice.invoice_total}),ledgers:document?.source?.invoice?.ledgers||[]},
    detailedJson:{sha256,sources:invoice.sources,context:invoice.context||'',deliveryReferenceText:invoice.delivery_reference_text||'',chargesAndTotals:invoice.charges_and_totals||[],linkedDeliveryChallans:invoice.linked_delivery_challans||[],accountingLines:invoice.accounting_lines||[],unassignedLines:invoice.unassigned_lines||[],originalInvoice:invoice}};
  const normalized=[];
  const items=invoice.items.length?invoice.items:[null];
  if(document&&invoice.items.length&&existingRows.length!==invoice.items.length)throw Error(`Existing line count differs: ${invoice.invoice_number}`);
  for(const [index,item]of items.entries()) {
   const old=existingRows.find(r=>r.sourceLineIndex===index);
   if(document&&!old)throw Error(`Existing source line missing: ${invoice.invoice_number}/${index}`);
   if(old&&item&&(old.itemName!==item.description||Number(old.amount)!==Number(item.amount)||Number(old.quantity)!==Number(item.quantity)))throw Error(`Existing line identity/values differ: ${invoice.invoice_number}/${index}`);
   const mapping=item?mappings[index]:{fields:{quantityRole:'accounting_only'},evidence:{jobNumbers:context.jobNumbers,serialNumbers:context.serialNumbers,lotNumbers:context.lotNumbers,allocationRequired:context.jobNumbers.length>1}};
   const fields={...mapping.fields};
   for(const field of ['jobReference','serialReference','lotReference']) {
    const ambiguous=field==='jobReference'?mapping.evidence.explicitJobNumbers?.length>1||mapping.evidence.jobNumbersNeedingConfirmation?.length:field==='serialReference'?mapping.evidence.serialNumbers?.length>1:mapping.evidence.lotNumbers?.length>1;
    if(!fields[field]&&!ambiguous&&old?.[field])fields[field]=old[field];
   }
   const description=item?(item.description_lines||[]).map(l=>l.text).join('\n'):invoice.context||'';
   const line={...old,...base,...fields,itemName:item?.description||'',description,
    quantity:item?.quantity??null,quantityText:item?.quantity==null?'':`${item.quantity} ${item.unit||''}`.trim(),unit:item?.unit||'',rate:item?.rate??null,amount:item?.amount??null,
    sourceLineIndex:index,lineIdentity:old?.lineIdentity||`detailed-item-${index+1}`,sourceKind:old?.sourceKind||'detailed-json',bridgeId:old?.bridgeId||'detailed-json-import',
    sourceAlterId:old?.sourceAlterId??document?.alterId??0,source:{...old?.source,description,details:{...old?.source?.details,...nonempty({hsnSac:item?.hsn_sac}),productCodeTexts:mapping.evidence.productCodeTexts||[],sizeTexts:mapping.evidence.sizeTexts||[],ctpColourTexts:mapping.evidence.ctpColourTexts||[],packingTexts:mapping.evidence.packingTexts||[]}},
    invoiceContext:context,detailedSalesRecordId:invoice.record_id,detailedSalesImportId:importId,detailedJsonMapping:{...mappingStamp,source:item?.source||invoice.sources?.[0],evidence:mapping.evidence},
    processingState:'REVIEW_REQUIRED',reportOnly:true,syncMode:old?.syncMode||'BACKFILL',reviewHold:hold,proposedPayloads:[],automaticMatch:null,suggestedMatch:null,
    version:Number(old?.version||0)+1,updatedAt:now};
   const review=dispatchReviewSummary({...line,flags:[]});
   line.flags=review.reasons.filter(r=>r.category!=='Awaiting your approval').map((r,n)=>({code:`detailed_source_${n}`,severity:r.category==='ERP match pending'?'visibility':'block',reason:r.reason}));
   const event={at:now,state:'REVIEW_REQUIRED',actor:{type:'user-request-detailed-sales-mapping',userId:policy.enabledBy},message:'Source fields independently checked against embedded raw cells and mapped for review. No ERP request sent.',importId};
   const {_id,events,...set}=line;void events;
   if(old){rowOps.push({updateOne:{filter:{_id:old._id,version:old.version??{$exists:false},processingState:old.processingState,attemptId:{$in:[null]}},update:{$set:set,$push:{events:event}}}});report.updatedLines++;expectedRows.push({_id:old._id,...set});}
   else{const id=new ObjectId();rowOps.push({insertOne:{document:{_id:id,...set,createdAt:now,events:[event],sourceOriginal:{...base,...fields,itemName:set.itemName,description,quantity:set.quantity,unit:set.unit}}}});report.newReviewLines++;expectedRows.push({_id:id,...set});}
   if(fields.quantityRole==='charge_only')report.chargeLines++;else if(fields.quantityRole==='physical_item')report.physicalItemLines++;
   normalized.push({...set,detailedJsonEvidence:mapping.evidence,events:undefined,candidateOrders:undefined,jobEntries:undefined});
  }
  const docFields={...base,documentState:'RECEIVED',alterId:document?.alterId??0,reportOnly:true,syncMode:document?.syncMode||'BACKFILL',reviewHold:hold,
   invoiceContext:context,...nonempty({consignee:invoice.consignee,buyerGstin:invoice.buyer_gstin,invoiceTotal:invoice.invoice_total,poNumber:invoice.po_reference}),
   ...(context.challanNumbers.length===1?{challanNo:context.challanNumbers[0]}:{}),...(context.challanNumbers.length?{linkedDnNos:context.challanNumbers.join(', ')}:{}),
   jobNumbers:context.jobNumbers,serialNumbers:context.serialNumbers,lotNumbers:context.lotNumbers,physicalQuantity:context.physicalQuantity,
   physicalQuantityCandidate:context.physicalQuantityCandidate,physicalUnit:context.physicalUnit,quantityVerification:context.quantityVerification,
   detailedSalesRecordId:invoice.record_id,detailedSalesImportId:importId,detailedJsonMapping:mappingStamp,source:invoiceSource,lines:normalized,updatedAt:now};
  if(document){docOps.push({updateOne:{filter:{_id:document._id,updatedAt:document.updatedAt},update:{$set:docFields}}});report.updatedInvoices++;expectedDocs.push({_id:document._id,...docFields});}
  else{const id=new ObjectId();docOps.push({insertOne:{document:{_id:id,...docFields,createdAt:now,sourceKind:'detailed-json',bridgeId:'detailed-json-import'}}});expectedDocs.push({_id:id,...docFields});}
  if(context.quantityVerification==='source_dn_quantity_match')report.sourceDnVerifiedInvoices++;
  for(const reference of context.challanNumbers){if(!invoiceLinks.has(reference))invoiceLinks.set(reference,[]);invoiceLinks.get(reference).push({invoice,context,mappings});}
 }
 // Enrich a generic DN only when one invoice physical line and one DN line
 // independently agree on party, date, quantity and unit. Preserve original DN.
 for(const [reference,links]of invoiceLinks) {
  if(links.length!==1)continue;
  const {invoice,context,mappings}=links[0];
  const notes=documents.filter(d=>/delivery|^dn$/i.test(d.voucherTypeName)&&[d.voucherNumber,d.challanNo].includes(reference));
  const physical=invoice.items.map((item,index)=>({item,mapping:mappings[index]})).filter(x=>x.mapping.fields.quantityRole==='physical_item');
  if(notes.length!==1||physical.length!==1||context.challanNumbers.length!==1||context.quantityVerification!=='source_dn_quantity_match')continue;
  const dn=notes[0],dnRows=rows.filter(r=>r.voucherGuid===dn.voucherGuid),{item,mapping}=physical[0];
  if(dnRows.length!==1||protectedRow(dnRows[0])||dn.writeLock?.expiresAt>now)continue;
  const row=dnRows[0];
  const suppliedNote=invoice.linked_delivery_challans.find(n=>n.challan_number===reference);
  if(!suppliedNote||dn.voucherDate!==suppliedNote.date||normalize(row.partyName)!==normalize(invoice.buyer)||row.quantity!==item.quantity||normalize(row.unit)!==normalize(item.unit)||!mapping.fields.jobReference||mapping.evidence.allocationRequired)continue;
  const fields=nonempty({jobReference:mapping.fields.jobReference,serialReference:mapping.fields.serialReference,lotReference:mapping.fields.lotReference,poNumber:invoice.po_reference});
  const set={...fields,linkedInvoiceNumbers:[invoice.invoice_number],invoiceContext:context,quantityRole:'physical_item',physicalQuantity:row.quantity,physicalQuantityCandidate:row.quantity,
   detailedSalesImportId:importId,detailedJsonMapping:{sha256,fileName:report.sourceFile,at:now,evidence:{...mapping.evidence,jobReferenceScope:'unique_linked_invoice_quantity_unit_party_match'}},
   reviewHold:{importId,at:now,reason:'Linked detailed invoice mapped for review; posting requires approval.',previousReportOnly:row.reportOnly,previousSyncMode:row.syncMode},
   reportOnly:true,processingState:'REVIEW_REQUIRED',flags:[{code:'detailed_source_erp_pending',severity:'visibility',reason:'Unique linked invoice JOB/product references mapped. Fresh ERP order and duplicate checks pending.'}],
   automaticMatch:null,proposedPayloads:[],version:Number(row.version||0)+1,updatedAt:now};
  rowOps.push({updateOne:{filter:{_id:row._id,version:row.version??{$exists:false},processingState:row.processingState,attemptId:{$in:[null]}},update:{$set:set,$push:{events:{at:now,state:'REVIEW_REQUIRED',actor:{type:'user-request-linked-invoice-mapping'},message:'Mapped references from unique linked invoice with equal party, quantity and unit. Original DN product and quantity retained.',importId}}}}});
  expectedRows.push({...row,...set});
  const docSet={linkedInvoiceNumbers:[invoice.invoice_number],detailedSalesImportId:importId,reviewHold:set.reviewHold,reportOnly:true,lines:dn.lines.map((line,index)=>index===row.sourceLineIndex?{...line,...fields,invoiceContext:context,detailedJsonEvidence:set.detailedJsonMapping.evidence}:line),updatedAt:now};
  docOps.push({updateOne:{filter:{_id:dn._id,updatedAt:dn.updatedAt},update:{$set:docSet}}});expectedDocs.push({...dn,...docSet});report.linkedDnMappedLines++;
 }
 report.missingFields={};report.reviewReasons={};
 for(const row of expectedRows){const review=dispatchReviewSummary(row);for(const f of review.source.filter(f=>!f.available))report.missingFields[f.label]=(report.missingFields[f.label]||0)+1;for(const category of new Set(review.reasons.map(r=>r.category)))report.reviewReasons[category]=(report.reviewReasons[category]||0)+1;}
 report.reviewRequiredLines=expectedRows.length;
 report.sourceItemLines=verified.invoices.reduce((n,v)=>n+v.invoice.items.length,0);
 if(existingImport?.status==='IMPORTING'&&existingImport.summary)for(const key of ['existingInvoices','newInvoices','incompleteRecords','updatedInvoices','updatedLines','newReviewLines'])report[key]=existingImport.summary[key];
 const summary={...report,protectedSkipped:report.protectedSkipped};
 await writeFile(`${directory}/preview.json`,JSON.stringify(summary,null,2));
 if(apply){
  const backup=`${directory}/before-${sha256.slice(0,12)}.json`;
  if(!existsSync(backup))await writeFile(backup,JSON.stringify({at:now,policy,documents,rows}),{mode:0o600,flag:'wx'});
  // Keep transactions short on the shared cluster. Each voucher and its
  // related item rows remain atomic; batches are resumable by source identity.
  await db.collection('dispatch_json_imports').updateOne({_id:importId},{$setOnInsert:{createdAt:now,companyKey,sha256,fileName:report.sourceFile,sourceGzip:gzipSync(bytes),sourceEncoding:'gzip',undatedFragments:input.undated_source_fragments||[],excludedOutOfPeriod:input.excluded_out_of_period_records||[]},$set:{status:'IMPORTING',summary,updatedAt:now}},{upsert:true});
  for(let offset=0;offset<docOps.length;offset+=10){
   const batchDocs=docOps.slice(offset,offset+10);
   const guids=new Set(expectedDocs.slice(offset,offset+10).map(d=>d.voucherGuid));
   const batchRows=rowOps.filter((op,index)=>guids.has(expectedRows[index].voucherGuid));
   const session=client.startSession();
   try{await session.withTransaction(async()=>{
    const stillPaused=await db.collection('dispatch_settings').findOne({_id:'received-automation',enabled:false,generation:policy.generation},{session});
    if(!stillPaused)throw Error('Posting authorization changed; source update cancelled.');
    const d=await db.collection('dispatch_documents').bulkWrite(batchDocs,{session});
    const r=await db.collection('dispatch_lines').bulkWrite(batchRows,{session});
    if(d.matchedCount+d.insertedCount!==batchDocs.length||r.matchedCount+r.insertedCount!==batchRows.length)throw Error('Concurrent source change: batch rolled back.');
    await db.collection('dispatch_json_imports').updateOne({_id:importId},{$set:{completedDocuments:Math.min(offset+10,docOps.length),updatedAt:new Date()}},{session});
   });}finally{await session.endSession();}
   console.log(JSON.stringify({stage:'mapped',documents:Math.min(offset+10,docOps.length),total:docOps.length}));
  }
  const actualRows=await db.collection('dispatch_lines').find({_id:{$in:expectedRows.map(r=>r._id)}},{projection:{jobReference:1,serialReference:1,lotReference:1,quantityRole:1,physicalQuantity:1,invoiceContext:1,detailedJsonMapping:1,reportOnly:1,reviewHold:1}}).toArray();
  const actualDocs=await db.collection('dispatch_documents').find({_id:{$in:expectedDocs.map(d=>d._id)}},{projection:{detailedSalesImportId:1,lines:1}}).toArray();
  for(const expected of expectedRows){const row=actualRows.find(r=>r._id.equals(expected._id));for(const field of ['jobReference','serialReference','lotReference','quantityRole','physicalQuantity','invoiceContext','detailedJsonMapping','reportOnly','reviewHold'])if(JSON.stringify(row?.[field])!==JSON.stringify(expected[field]))throw Error(`Readback differs: ${expected._id}/${field}`);}
  for(const expected of expectedDocs){const doc=actualDocs.find(d=>d._id.equals(expected._id));if(doc?.detailedSalesImportId!==importId||JSON.stringify(doc.lines)!==JSON.stringify(JSON.parse(JSON.stringify(expected.lines,(_key,value)=>value===undefined?null:value))))throw Error(`Document readback differs: ${expected._id}`);}
  report.readbackVerified=true;report.backup=backup;report.finishedAt=new Date();
  await db.collection('dispatch_json_imports').updateOne({_id:importId},{$set:{summary:report,readbackVerified:true,status:'REVIEW_READY'}});
  await writeFile(`${directory}/result.json`,JSON.stringify(report,null,2));
 }
 console.log(JSON.stringify({...report,applied:apply}));
 }
}catch(error){console.error(JSON.stringify({error:error.name,code:error.code,labels:error.errorLabels,writeErrors:error.writeErrors?.slice(0,3).map(e=>({index:e.index,code:e.code,message:e.errmsg})),message:String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g,'[redacted]')}));process.exitCode=1;}finally{await client.close();}
