// GET only. Never print credentials, raw responses, upstream errors or tokens.
process.loadEnvFile('.env.local');
try {
 const key=process.env.ERP_SCHEDULE_API_KEY;
 if(!key)throw new Error('unavailable');
 const base=(process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/,'');
 const response=await fetch(`${base}/api/schedule/operations?status=all`,{method:'GET',headers:{Accept:'application/json',Authorization:`Bearer ${key}`},redirect:'manual',signal:AbortSignal.timeout(25000)});
 if(response.status!==200) {console.log(`unverified: ERP operations HTTP ${response.status}`);process.exitCode=1;}
 else {
  const operations=await response.json();if(!Array.isArray(operations))throw new Error('shape');
  const names=[...new Set(operations.map(op=>String(op.operationName||op.type||'')).filter(name=>/scodi[xs]|scodex|spot.*uv|spot.*u\.v/i.test(name)))].sort();
  console.log(JSON.stringify({verifiedAt:new Date().toISOString(),method:'GET',exactOperationNames:names,scodixExact:names.includes('SCODIX'),spotUvIdentity:'unverified: name inventory does not establish whether Spot U.V. is the same process'},null,2));
 }
} catch {console.log('unverified: ERP operation inventory network/response unavailable');process.exitCode=1;}
