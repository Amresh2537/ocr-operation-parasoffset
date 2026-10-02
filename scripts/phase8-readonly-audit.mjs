import { readFileSync, writeFileSync } from 'node:fs';
import { discoverJobCards, uniqueJobCards, publicJobCard, operationAvailability } from '../src/lib/job-card-match.mjs';
import { rankMachineCandidates } from '../src/lib/machine-matcher.mjs';
import { suggestedProductionDate } from '../src/lib/production-date.mjs';

process.loadEnvFile('.env.local');
const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/,'');
const requests=[];
const cache=new Map();
async function read(path) {
  if (!/^\/api\/(?:job-cards|schedule\/(?:operations|machines))(?:\?|$)/.test(path)) throw new Error('Read-only path denied');
  if (cache.has(path)) return cache.get(path);
  const promise=(async()=>{
    const schedule=path.startsWith('/api/schedule/');
    const key=process.env[schedule?'ERP_SCHEDULE_API_KEY':'ERP_AUTH_SERVICE_KEY'];
    if (!key) throw new Error('ERP read credential missing');
    const response=await fetch(base+path,{method:'GET',redirect:'error',headers:schedule?{Authorization:`Bearer ${key}`}:{'x-service-key':key},signal:AbortSignal.timeout(90000)});
    const body=await response.json();
    requests.push({method:'GET',path,status:response.status,count:Array.isArray(body)?body.length:null});
    if (!response.ok || !Array.isArray(body)) throw new Error(`ERP read failed HTTP ${response.status}`);
    return {code:response.status,body};
  })();
  cache.set(path,promise);
  return promise;
}
if (process.argv.includes('--refresh-vpko')) {
  const file='reports/phase8-readonly-evidence-2026-10-02.json';
  const report=JSON.parse(readFileSync(file,'utf8'));
  await read('/api/job-cards?search=VPKO');
  report.requests.push(...requests);
  report.A.terms=[...new Set([...report.A.terms,'VPKO'])];
  writeFileSync(file,JSON.stringify(report,null,2));
  console.log(JSON.stringify(requests));
  process.exit(0);
}
if (process.argv.includes('--refresh-lamination')) {
  const file='reports/phase8-readonly-evidence-2026-10-02.json';
  const report=JSON.parse(readFileSync(file,'utf8'));
  const [operations,machines]=await Promise.all([read('/api/schedule/operations?status=all&jobCardNumber=877'),read('/api/schedule/machines')]);
  report.operations[877]={rows:operations.body,lamination:operationAvailability(operations.body.map(op=>({...op,operationId:op.operationKey})),report.B.source)};
  report.laminationRepresentation={checkedAt:new Date().toISOString(),operations:operations.body.filter(op=>/lamination/i.test(op.operationName || '')),machines:machines.body.filter(machine=>/lamination/i.test(machine.name))};
  report.requests.push(...requests);
  writeFileSync(file,JSON.stringify(report,null,2));
  console.log(JSON.stringify(report.laminationRepresentation,null,2));
  process.exit(0);
}
const A={jobName:'VPKO 4612',jobNameSearch:'VPKO 4612',sourceMachineName:'Sakurai',processType:'UV COATING',workDate:'2026-09-28'};
const B={jobNumber:397,jobName:'Pinwheel Book I Can Colour Princess',jobNameSearch:'Pinwheel Book I Can Colour Princess',processType:'LAMINATION',workDate:'2026-09-28'};
const [a,b,machines]=await Promise.all([discoverJobCards(A,read),discoverJobCards(B,read),read('/api/schedule/machines')]);
const fyChecks=[];
for (let year=2026;year>=2020;year--) {
  const params=new URLSearchParams({search:'397',fyStart:`${year}-04-01`,fyEnd:`${year+1}-03-31`});
  const result=await read(`/api/job-cards?${params}`);
  fyChecks.push({financialYear:`${year}-${String(year+1).slice(-2)}`,cards:uniqueJobCards(result.body).filter(card=>card.jobCardNumber===397).map(publicJobCard)});
}
const operations={};
for (const jc of new Set([397,814,...a.cards.slice(0,5).map(card=>card.jobCardNumber)])) {
  const response=await read(`/api/schedule/operations?status=all&jobCardNumber=${jc}`);
  operations[jc]={rows:response.body,lamination:operationAvailability(response.body.map(op=>({...op,operationId:op.operationKey})),B)};
}
const report={scope:'Read-only ERP GETs only. No database, production application or ERP writes.',checkedAt:new Date().toISOString(),mappingVerification:'unverified — original PDFs and ERP mappings require human verification',requests,
  A:{source:A,terms:a.terms,candidates:a.cards.map(publicJobCard),machine:rankMachineCandidates(machines.body,'Sakurai'),date:suggestedProductionDate('28-09-26',{referenceDate:'2026-10-02'})},
  B:{source:B,terms:b.terms,candidates:b.cards.map(publicJobCard),autoSelected:b.autoSelected,needsReview:b.needsReview},jc397FinancialYears:fyChecks,operations};
writeFileSync('reports/phase8-readonly-evidence-2026-10-02.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({A:a.cards.slice(0,8).map(c=>({jc:c.jobCardNumber,fy:c.financialYear,name:c.jobName,score:c.score})),B:b.cards.slice(0,8).map(c=>({jc:c.jobCardNumber,fy:c.financialYear,name:c.jobName,score:c.score,conflict:c.nameConflict,operation:c.operationAvailable})),jc397FinancialYears:fyChecks.map(f=>({fy:f.financialYear,cards:f.cards.map(c=>({jc:c.jobCardNumber,name:c.jobName,client:c.clientName}))})),machine:report.A.machine.autoSelected?.id,date:report.A.date,requests:requests.length},null,2));
