import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { dispatchReviewSummary } from '@/lib/dispatch-review-summary.mjs';
import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error:'Dispatch access required.' },{status:403});
  try {
    const db=await database({ensureIndexes:false,interactive:true});
    const options={maxTimeMS:8000,signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])};
    const latest=await db.collection('dispatch_json_imports').findOne({status:'REVIEW_READY'}, {...options,sort:{createdAt:-1},projection:{summary:1,fileName:1,readbackVerified:1,createdAt:1}});
    if(!latest)return Response.json({import:null},{headers:{'Cache-Control':'no-store'}});
    const rows=await db.collection('dispatch_lines').find({detailedSalesImportId:latest._id,sourcePresent:true},{...options,projection:{erpOrderEvidence:1,postingStatus:1,existingDocumentCandidates:1,erpTransactionId:1,verifiedAt:1,evaluatedAt:1,lastTechnicalError:1,overrides:1,voucherNumber:1,voucherDate:1,itemName:1,partyName:1,description:1,jobReference:1,serialReference:1,lotReference:1,poNumber:1,challanNo:1,linkedDnNos:1,quantity:1,unit:1,rate:1,amount:1,quantityRole:1,physicalQuantity:1,physicalQuantityCandidate:1,invoiceContext:1,detailedJsonMapping:1,reviewHold:1,processingState:1,flags:1,automaticMatch:1,proposedPayloads:1}}).limit(10001).toArray();
    const categories={},states={},missing={},optional={};
    for(const row of rows){states[row.processingState]=(states[row.processingState]||0)+1;const review=dispatchReviewSummary(row),posting=dispatchPostingStatus(row);for(const key of new Set(posting.blockers.map(r=>r.code.replaceAll('_',' '))))categories[key]=(categories[key]||0)+1;for(const field of review.source.filter(f=>!f.available)){const counts=field.required?missing:optional;counts[field.label]=(counts[field.label]||0)+1;}}
    return Response.json({import:{id:latest._id,fileName:latest.fileName,at:latest.createdAt,readbackVerified:latest.readbackVerified,summary:latest.summary},
      live:{rows:rows.length,truncated:rows.length>10000,states,categories,requiredMissing:missing,optionalMissing:optional}}, {headers:{'Cache-Control':'no-store'}});
  } catch(error){return errorResponse(error);}
}
