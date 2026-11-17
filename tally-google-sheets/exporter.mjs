// Standalone Node.js 20+ exporter. No npm install required; never imports into Tally.
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, open, unlink } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const directory = path.dirname(fileURLToPath(import.meta.url));
export function escapeXml(value) {
  return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
}
export function value(xml, tag) {
  const text = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'i'))?.[1] || '';
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&#(x[\da-f]+|\d+);/gi,(_,n)=>String.fromCodePoint(n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n)))
    .replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&apos;',"'").replaceAll('&amp;','&').trim();
}
export function records(xml, tag) {
  // CMPINFO contains counters named VOUCHER and COMPANY, not source objects.
  const clean = xml.replace(/<CMPINFO(?:\s[^>]*)?>[\s\S]*?<\/CMPINFO\s*>/gi,'');
  return [...clean.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}\\s*>`,'gi'))].map(m=>m[0]);
}
export function collectionRequest(company, mode, masterId) {
  const methods = mode === 'companies' ? ['NAME','GUID'] : mode === 'index'
    ? ['GUID','MASTERID','ALTERID','DATE','VOUCHERTYPENAME','VOUCHERNUMBER']
    : ['*','ALLINVENTORYENTRIES.*','INVENTORYENTRIES.*',
      ...['ALLINVENTORYENTRIES','INVENTORYENTRIES'].flatMap(prefix=>[
        `${prefix}.BASICUSERDESCRIPTION.*`,`${prefix}.BATCHALLOCATIONS.*`,`${prefix}.ORDERALLOCATIONS.*`,
        `${prefix}.ACCOUNTINGALLOCATIONS.*`,`${prefix}.RATEDETAILS.*`,`${prefix}.GSTDETAILS.*`]),
      'ALLLEDGERENTRIES.*','LEDGERENTRIES.*','ALLLEDGERENTRIES.BILLALLOCATIONS.*',
      'LEDGERENTRIES.BILLALLOCATIONS.*','BASICORDERDETAILS.*','BASICORDERTERMS.*',
      'BASICBUYERADDRESS.*','CONSIGNEEADDRESS.*','ADDRESS.*','EWAYBILLDETAILS.*','EWAYBILLDETAILS.TRANSPORTERDETAILS.*'];
  if(mode==='detail'&&!/^[1-9]\d*$/.test(String(masterId)))throw new Error('Valid MasterID required.');
  const filter=mode==='detail'?'<FILTER>SelectedVoucher</FILTER>':'';
  const formula=mode==='detail'?`<SYSTEM TYPE="Formulae" NAME="SelectedVoucher">$$Number:$MasterID = ${masterId}</SYSTEM>`:'';
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>SheetExport</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company?`<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>`:''}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="SheetExport" ISINITIALIZE="Yes"><TYPE>${mode==='companies'?'Company':'Voucher'}</TYPE>${methods.map(m=>`<NATIVEMETHOD>${m}</NATIVEMETHOD>`).join('')}${filter}</COLLECTION>${formula}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}

async function readTally(config, request, maxBytes) {
  const url=new URL(config.tallyUrl);
  if(!['http:','https:'].includes(url.protocol))throw new Error('Tally URL must be HTTP(S).');
  const text=await new Promise((resolve,reject)=>{
    const body=Buffer.from(request,'utf8');
    const req=(url.protocol==='https:'?https:http).request(url,{method:'POST',agent:false,headers:{'Content-Type':'text/xml; charset=utf-8','Content-Length':body.length,Connection:'close'}},res=>{
      const chunks=[];let length=0;
      if(res.statusCode!==200){res.resume();reject(new Error(`Tally HTTP ${res.statusCode}`));return;}
      res.on('data',chunk=>{length+=chunk.length;if(length>maxBytes){res.destroy(new Error('Tally response exceeds size limit. Narrow date range cannot reduce index size; use a smaller company/export.'));}else chunks.push(chunk);});
      res.once('error',reject);
      res.once('end',()=>{
        const buffer=Buffer.concat(chunks);
        // Tally may return UTF-16 with a BOM even when UTF-8 was requested.
        resolve(buffer[0]===255&&buffer[1]===254?buffer.subarray(2).toString('utf16le'):buffer.toString('utf8'));
      });
    });
    const timer=setTimeout(()=>req.destroy(new Error('Tally request timed out.')),config.timeoutSeconds*1000);
    req.once('close',()=>clearTimeout(timer));req.once('error',reject);req.end(body);
  });
  if(!/<\/ENVELOPE\s*>/i.test(text))throw new Error('Incomplete Tally XML response.');
  const error=value(text,'LINEERROR');if(error)throw new Error(`Tally: ${error}`);
  if(value(text,'STATUS')==='0')throw new Error('Tally rejected the XML request.');
  return text;
}

export function selectIndex(xml, config) {
  const types=new Set(config.voucherTypes.map(v=>v.trim().toLowerCase()));
  const numbers=new Set(config.voucherNumbers || []);
  const seen=new Set();
  return records(xml,'VOUCHER').map(record=>({guid:value(record,'GUID'),masterId:value(record,'MASTERID'),alterId:value(record,'ALTERID'),number:value(record,'VOUCHERNUMBER'),type:value(record,'VOUCHERTYPENAME'),date:value(record,'DATE')}))
    .filter(v=>types.has(v.type.toLowerCase())&&v.date>=config.fromDate.replaceAll('-','')&&v.date<=config.toDate.replaceAll('-','')&&(!numbers.size||numbers.has(v.number)))
    .map(v=>{
      if(!v.guid||!v.number||!/^[1-9]\d*$/.test(v.masterId)||!/^\d+$/.test(v.alterId)||!/^\d{8}$/.test(v.date))throw new Error('Selected voucher is missing identity, date or version.');
      if(seen.has(v.guid))throw new Error('Duplicate voucher GUID in Tally index.');seen.add(v.guid);return v;
    }).sort((a,b)=>a.date.localeCompare(b.date)||a.number.localeCompare(b.number,'en',{numeric:true}));
}
export function validateDetail(xml, expected) {
  const found=records(xml,'VOUCHER');
  if(found.length!==1)throw new Error(`Expected one voucher; Tally returned ${found.length}.`);
  const voucher=found[0];
  for(const [tag,property] of [['GUID','guid'],['MASTERID','masterId'],['ALTERID','alterId'],['VOUCHERNUMBER','number'],['VOUCHERTYPENAME','type'],['DATE','date']]) {
    if(value(voucher,tag)!==expected[property])throw new Error(`Voucher changed or mismatched (${tag}); rerun sync.`);
  }
  return voucher;
}

async function upload(config,payload) {
  const response=await fetch(config.appsScriptUrl,{method:'POST',redirect:'follow',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,token:config.token,protocol:1}),signal:AbortSignal.timeout(300000)});
  let result;
  try{result=await response.json();}catch{throw new Error(`Apps Script returned non-JSON (HTTP ${response.status}). Check deployment URL and access settings.`);}
  const hash=createHash('sha256').update(payload.xml).digest('hex');
  const key=JSON.stringify([payload.companyGuid,payload.guid]);
  if(!response.ok||!result.ok)throw new Error(result.error||`Apps Script HTTP ${response.status}`);
  if(result.key!==key||result.guid!==payload.guid||result.sha256!==hash||!['SAVED','UNCHANGED'].includes(result.status))throw new Error('Apps Script acknowledgement does not match this voucher.');
  return result;
}

async function main() {
  const config=JSON.parse(await readFile(path.join(directory,'config.json'),'utf8').catch(()=>{throw new Error('Copy config.example.json to config.json and fill in settings first.');}));
  if(!config.companyName?.trim()||config.companyName.includes('COPY EXACT'))throw new Error('Set the exact open Tally company name in config.json.');
  if(!Array.isArray(config.voucherTypes)||!config.voucherTypes.length)throw new Error('Set voucherTypes in config.json.');
  for(const name of ['fromDate','toDate'])if(!/^\d{4}-\d{2}-\d{2}$/.test(config[name]||'')||isNaN(Date.parse(config[name])))throw new Error(`Invalid ${name}.`);
  if(config.fromDate>config.toDate)throw new Error('fromDate must be before toDate.');
  config.timeoutSeconds=Math.max(25,Math.min(3600,Number(config.timeoutSeconds)||300));
  if(!process.argv.includes('--list-types')) {
    if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(config.appsScriptUrl||'')||config.appsScriptUrl.includes('DEPLOYMENT_ID'))throw new Error('Set the deployed Google Apps Script /exec URL.');
    if(!config.token||config.token.includes('COPY '))throw new Error('Set token from Apps Script properties.');
  }
  const data=path.join(directory,'data');await mkdir(data,{recursive:true});
  const lockPath=path.join(data,'sync.lock');
  const lock=await open(lockPath,'wx').catch(()=>{throw new Error('Another export is running. If a previous run crashed, close it and delete data/sync.lock.');});
  try {
    const companyXML=await readTally(config,collectionRequest('', 'companies'),16*1024*1024);
    const companies=records(companyXML,'COMPANY');
    const company=companies.find(c=>value(c,'NAME').trim().toLowerCase()===config.companyName.trim().toLowerCase());
    if(!company||!value(company,'GUID'))throw new Error('Exact company not open, or company GUID missing. Check the company name in Tally.');
    const companyGuid=value(company,'GUID');
    console.log('Reading voucher index from Tally...');
    const index=await readTally(config,collectionRequest(config.companyName,'index'),64*1024*1024);
    await writeFile(path.join(data,'last-index.xml'),index);
    const counts={};for(const v of records(index,'VOUCHER')){const t=value(v,'VOUCHERTYPENAME');counts[t]=(counts[t]||0)+1;}
    console.log('Available voucher types:',JSON.stringify(counts));
    if(process.argv.includes('--list-types'))return;
    const vouchers=selectIndex(index,config);
    if(!vouchers.length)throw new Error('No matching vouchers. Check exact voucher types, dates and voucherNumbers.');
    const xmlDirectory=path.join(data,'xml');await mkdir(xmlDirectory,{recursive:true});
    const summary={startedAt:new Date().toISOString(),company:config.companyName,selected:vouchers.length,saved:0,unchanged:0,vouchers:[]};
    await writeFile(path.join(data,'last-run.json'),JSON.stringify(summary,null,2));
    for(const [i,v] of vouchers.entries()) {
      console.log(`[${i+1}/${vouchers.length}] ${v.type} ${v.number}`);
      const response=await readTally(config,collectionRequest(config.companyName,'detail',v.masterId),16*1024*1024);
      const xml=validateDetail(response,v);
      const hash=createHash('sha256').update(xml).digest('hex');
      // Local immutable backup exists BEFORE any Google write; file name never contains user paths.
      await writeFile(path.join(xmlDirectory,hash+'.xml'),xml);
      const result=await upload(config,{xml,guid:v.guid,alterId:v.alterId,company:config.companyName,companyGuid,fetchedAt:new Date().toISOString()});
      summary[result.status==='SAVED'?'saved':'unchanged']++;
      summary.vouchers.push({number:v.number,guid:v.guid,sha256:hash,status:result.status,warnings:result.warnings||[]});
      await writeFile(path.join(data,'last-run.json'),JSON.stringify(summary,null,2));
      for(const warning of result.warnings||[])console.log('  Warning: '+warning);
    }
    summary.completedAt=new Date().toISOString();await writeFile(path.join(data,'last-run.json'),JSON.stringify(summary,null,2));
    console.log(`Complete: ${summary.saved} saved, ${summary.unchanged} unchanged. See data/last-run.json.`);
  } finally {await lock.close();await unlink(lockPath);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(error=>{console.error('Export stopped:',error.message);process.exitCode=1;});
