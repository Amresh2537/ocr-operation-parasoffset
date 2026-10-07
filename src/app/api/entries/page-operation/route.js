import { userNameForAudit } from '@/lib/saved-user-display.mjs';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession, erpError } from '@/lib/erp';
import { pdfErpMasterRequest } from '@/lib/pdf-erp-cache';
import { isManualLamination } from '@/lib/production-policy.mjs';
import { pageOperationEligible, pageOperationUpdate } from '@/lib/page-operation.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
async function operationNames() {
 const result=await pdfErpMasterRequest('/api/schedule/operations?status=all');
 if(result.code!==200 || !Array.isArray(result.body))throw erpError(result,'ERP operation list');
 return [...new Set(result.body.map(op=>op.operationName).filter(name=>name && !isManualLamination(name)))].sort();
}
export async function GET() {
 try {await requireErpSession();return Response.json({operationNames:await operationNames()});}
 catch(error){return errorResponse(error,400);}
}
export async function POST(request) {
 try {
  const session=await requireErpSession();
  const input=z.object({fileId:z.string().refine(ObjectId.isValid),page:z.number().int().positive(),operationName:z.string().trim().min(1).max(200),note:z.string().trim().min(8).max(1000)}).parse(await request.json());
  if(!(await operationNames()).includes(input.operationName))throw new Error('Choose an existing ERP operation. Creating operations is not allowed.');
  const db=await database();
  const rows=await db.collection('entries').find({fileId:new ObjectId(input.fileId),page:input.page,status:{$in:['PENDING_REVIEW','MATCHED']},attemptId:{$exists:false}}).toArray();
  const reviewerName = await userNameForAudit(db, session.user);
  let updated=0;
  for(const row of rows.filter(pageOperationEligible)) {
   const result=await db.collection('entries').updateOne({_id:row._id,updatedAt:row.updatedAt,status:row.status,"saveQueue.status":{$nin:["QUEUED","RUNNING"]},attemptId:{$exists:false}},pageOperationUpdate(input.operationName,session.user.userId,input.note, new Date(), reviewerName));updated+=result.modifiedCount;
  }
  return Response.json({updated,message:`Operation set on ${updated} missing-operation rows. Confirm each row before saving.`});
 } catch(error){return errorResponse(error,400);}
}
