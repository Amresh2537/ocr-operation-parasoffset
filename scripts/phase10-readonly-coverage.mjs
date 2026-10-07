import { MongoClient } from 'mongodb';
import { readFileSync, writeFileSync } from 'node:fs';
import { importCoverage } from '../src/lib/production-view.mjs';
import { missingSourceIdentity } from '../src/lib/save-eligibility.mjs';
process.loadEnvFile('.env.local');
const fixture=JSON.parse(readFileSync(new URL('../tests/fixtures/production-register-2026-09-28.json',import.meta.url)));
const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:5000});
try {
 await client.connect();
 // Direct read-only access: no application database() helper or index creation.
 const db=client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
 const inventory=await db.collection('files').find({}, {projection:{name:1,status:1,entryCount:1}}).toArray();
 const files=inventory;
 const rows=await db.collection('entries').find({fileId:{$in:files.map(f=>f._id)}}).toArray();
 const coverage=fixture.documents.map(document=>{
  const ids=files.filter(f=>f.name===document.fileName).map(f=>String(f._id));
  return {...importCoverage(document,rows.filter(r=>ids.includes(String(r.fileId)))),fileRecords:ids.length};
 });
 const candidateComparisons=fixture.documents.map(document=>{
  const family=document.fileName.split(' (')[0];
  return inventory.filter(file=>file.name.startsWith(family)).map(file=>{
   const loaded=rows.filter(row=>String(row.fileId)===String(file._id));
   const byLocation=new Map(loaded.map(row=>[`${row.page}|${row.sourceRow}`,row]));
   const contentDifferences=document.entries.flatMap(expected=>{
    const actual=byLocation.get(`${expected.page}|${expected.sourceRow}`);
    return actual && (expected.quantity!==actual.quantity || expected.jobName!==actual.jobName)?[{page:expected.page,sourceRow:expected.sourceRow,expected:{jobName:expected.jobName,quantity:expected.quantity},actual:{jobName:actual.jobName,quantity:actual.quantity}}]:[];
   });
   const pages=[...new Set([...document.entries,...loaded].map(row=>row.page))].sort((a,b)=>a-b);
   const pageCoverage=pages.map(page=>({page,expected:document.entries.filter(row=>row.page===page).length,loaded:loaded.filter(row=>row.page===page).length}));
   return {...importCoverage(document,loaded),actualFileName:file.name,pageCoverage,contentDifferences,comparison:'candidate by filename family; document identity unverified'};
  });
 }).flat();
 const unsafe269=await db.collection('entries').find({jobCardNumber:269}).toArray();
 const report={checkedAt:new Date().toISOString(),mode:'read-only; no ERP calls or database writes', database:db.databaseName, fileInventory:inventory.map(({_id,...file})=>({id:String(_id),...file})), coverage,candidateComparisons,
  jc269:unsafe269.filter(missingSourceIdentity).map(row=>({id:String(row._id),fileName:row.fileName,page:row.page,sourceRow:row.sourceRow,status:row.status,matchEvidence:row.matchEvidence||null,autoReadiness:row.autoReadiness||null,events:row.events||[],historicalMatchReason:row.matchEvidence?'recorded':'unverified: no structured match evidence'}))};
 writeFileSync(new URL('../docs/phase10/current-db-coverage.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report,null,2));
} finally {await client.close();}
