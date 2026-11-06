import { MongoClient } from 'mongodb';
import { dispatchListQuery, compareDispatchEntries, dispatchEntryGroups } from '../src/lib/dispatch-entry-list.mjs';
for(const file of ['.env.local','.env']) process.loadEnvFile(file);
const client=new MongoClient(process.env.MONGODB_URI,{maxPoolSize:2,serverSelectionTimeoutMS:10000,socketTimeoutMS:15000});
try {
 await client.connect(); const collection=client.db(process.env.MONGODB_DB || 'paras_pdf_extraction').collection('dispatch_lines');
 for(const view of ['entries','review']) {
  const {filter,sort}=dispatchListQuery(new URLSearchParams({view,direction:'desc'}));
  const rows=await collection.find(filter,{projection:{voucherDate:1,voucherNumber:1,voucherGuid:1,voucherTypeName:1,companyKey:1,sourceLineIndex:1,processingState:1},maxTimeMS:8000,signal:AbortSignal.timeout(15000)}).collation({locale:'en',numericOrdering:true}).sort(sort).limit(50).toArray();
  const displayed=rows.toSorted((a,b)=>compareDispatchEntries(a,b,{direction:'desc',group:'voucher'}));
  console.log(JSON.stringify({view,firstDatabaseDates:rows.slice(0,10).map(r=>r.voucherDate),firstDisplayDates:displayed.slice(0,10).map(r=>r.voucherDate),firstGroupDates:dispatchEntryGroups(displayed).slice(0,5).map(g=>g.rows[0].voucherDate)}));
 }
 const db=client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
 const coverage=await db.collection('dispatch_documents').aggregate([{$group:{_id:null,total:{$sum:1},oldest:{$min:'$voucherDate'},latest:{$max:'$voucherDate'}}}],{maxTimeMS:8000}).toArray();
 const latestRuns=await db.collection('dispatch_sync_runs').find({},{projection:{_id:0,status:1,startedAt:1,completedAt:1,documentsRecorded:1,linesRecorded:1},maxTimeMS:8000}).sort({startedAt:-1}).limit(2).toArray();
 console.log(JSON.stringify({coverage,latestRuns}));
 const distribution=await collection.aggregate([{$group:{_id:{type:{$type:'$voucherDate'},month:{$substrBytes:[{$convert:{input:'$voucherDate',to:'string',onError:'',onNull:''}},0,7]}},count:{$sum:1}}},{$sort:{'_id.month':-1}}],{maxTimeMS:8000}).toArray(); console.log(JSON.stringify({distribution}));
} catch(e) {console.error(JSON.stringify({error:e.name,code:e.code,message:e.message}));process.exitCode=1;} finally {await client.close();}
