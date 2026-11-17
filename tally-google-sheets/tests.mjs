import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { collectionRequest, selectIndex, validateDetail, records } from './exporter.mjs';

// XmlService-compatible nodes isolate business mapping from Google's XML parser.
function node(name,text='',children=[],attrs={}) {
  return {getName:()=>name,getText:()=>text,getChildren:()=>children,
    getAttribute:key=>key in attrs?{getValue:()=>attrs[key]}:null,
    getAttributes:()=>Object.entries(attrs).map(([key,value])=>({getName:()=>key,getValue:()=>value}))};
}
const leaf=(name,text)=>node(name,text);
function item(description,amount='21000') {
  return node('ALLINVENTORYENTRIES.LIST','',[
    leaf('STOCKITEMNAME','PRINTED BOX'),leaf('ACTUALQTY','840 pcs'),leaf('BILLEDQTY','840 pcs'),leaf('AMOUNT',amount),leaf('RATE','25/pcs'),
    node('BASICUSERDESCRIPTION.LIST','',description.map(d=>leaf('BASICUSERDESCRIPTION',d))),
    node('BATCHALLOCATIONS.LIST','',[leaf('BATCHNAME','Primary Batch'),leaf('ACTUALQTY','840 pcs'),leaf('TRACKINGNUMBER','POPL/1273/26-27')]),
    node('ORDERALLOCATIONS.LIST','',[leaf('ORDERNO','00042')]),
    node('RATEDETAILS.LIST','',[leaf('GSTRATE','5')])]);
}
function fixture({alterId='12',second=true}={}) {
  return node('VOUCHER','',[
    leaf('GUID','voucher-1'),leaf('MASTERID','123'),leaf('ALTERID',alterId),leaf('VOUCHERNUMBER','POPL/1273/26-27'),leaf('VOUCHERTYPENAME','Delivery Challan'),leaf('DATE','20261023'),leaf('PARTYLEDGERNAME','RAMSONS INDUSTRIES'),
    leaf('NARRATION','JOB 9999'),leaf('BASICSHIPDOCUMENTNO','1640'),leaf('BASICSHIPVESSELNO','HR69E7010'),leaf('BASICBUYERNAME','RAMSONS INDUSTRIES'),
    item(['PREMIUM BOTTLE BOX','7 B X 120','S.No 2293, JOB:- 1118']),
    ...(second?[item(['SEMORA COPPER BOTTLE','27 B X 120 + 1 B X 65','S.No 2292, JOB:- 1118'])]:[]),
    node('ALLLEDGERENTRIES.LIST','',[leaf('LEDGERNAME','RAMSONS INDUSTRIES'),leaf('ISPARTYLEDGER','Yes'),leaf('AMOUNT','-103625')]),
    node('CUSTOM.LIST','',[leaf('UNKNOWNFIELD','=HYPERLINK("https://example.invalid")'),leaf('HINDI','श्री राम वंदना')],{kind:'custom'})
  ],{REMOTEID:'voucher-1'});
}
function xml(n) {
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const attrs=n.getAttributes().map(a=>` ${a.getName()}="${escape(a.getValue())}"`).join('');
  return `<${n.getName()}${attrs}>${escape(n.getText())}${n.getChildren().map(xml).join('')}</${n.getName()}>`;
}
function fakeSheet() {
  const sheet={rows:[],maxRows:1000,maxCols:26,getLastRow(){return this.rows.length;},getMaxRows(){return this.maxRows;},getMaxColumns(){return this.maxCols;},insertColumnsAfter(_,n){this.maxCols+=n;},insertRowsAfter(_,n){this.maxRows+=n;},setFrozenRows(){},hideSheet(){},deleteRows(start,count){this.rows.splice(start-1,count);},
    getRange(start,col,n,width){
      const range={getValues:()=>Array.from({length:n},(_,i)=>Array.from({length:width},(_,j)=>sheet.rows[start+i-1]?.[col+j-1]??'')),setValues(values){
        if(sheet.failNext){sheet.failNext=false;throw new Error('Simulated quota failure');}
        values.forEach((row,i)=>{sheet.rows[start+i-1]??=[];row.forEach((v,j)=>{sheet.rows[start+i-1][col+j-1]=v;});});return range;}};
      for(const method of ['setBackground','setFontColor','setFontWeight','setNumberFormat','setVerticalAlignment'])range[method]=()=>range;
      return range;
    }};return sheet;
}
function runtime() {
  const sheets=new Map(),files=new Map();let root=fixture(),locked=false;
  const properties={SYNC_TOKEN:'secret',SPREADSHEET_ID:'sheet',XML_FOLDER_ID:'folder'};
  const ss={getSheetByName:n=>sheets.get(n),insertSheet:n=>{const s=fakeSheet();sheets.set(n,s);return s;}};
  const ctx=vm.createContext({console,PropertiesService:{getScriptProperties:()=>({getProperty:n=>properties[n]})},
    LockService:{getScriptLock:()=>({waitLock:()=>{locked=true;},hasLock:()=>locked,releaseLock:()=>{locked=false;}})},
    XmlService:{parse:input=>{assert.ok(input.startsWith('<ROOT xmlns:UDF='));assert.ok(!input.includes('&#4;'));return {getRootElement:()=>node('ROOT','',[root])};}},
    Utilities:{DigestAlgorithm:{SHA_256:1},Charset:{UTF_8:1},computeDigest:(_,text)=>[...createHash('sha256').update(text).digest()],newBlob:(text,type,name)=>({text,type,name})},
    SpreadsheetApp:{openById:()=>ss,flush:()=>{}},
    DriveApp:{getFolderById:()=>({getFilesByName:name=>({hasNext:()=>files.has(name),next:()=>files.get(name)}),createFile:blob=>{const f={getUrl:()=>`https://drive.google.com/file/d/${blob.name}`};files.set(blob.name,f);return f;}})},
    ContentService:{MimeType:{JSON:'application/json'},createTextOutput:text=>({setMimeType:()=>text})}});
  vm.runInContext(readFileSync(new URL('./Code.gs',import.meta.url),'utf8'),ctx);
  return {ctx,sheets,files,setRoot:r=>{root=r;},payload:()=>({protocol:1,token:'secret',xml:xml(root),company:'Company',companyGuid:'company-1',guid:'voucher-1',alterId:root.getChildren().find(n=>n.getName()==='ALTERID').getText()}),post:p=>JSON.parse(ctx.doPost({postData:{contents:JSON.stringify(p)}}))};
}

test('TDL requests all nested details and rejects unsafe MasterID',()=>{
  const request=collectionRequest('Company & Co','detail','123');
  assert.match(request,/Company &amp; Co/);
  for(const method of ['ALLINVENTORYENTRIES.BASICUSERDESCRIPTION.*','ALLINVENTORYENTRIES.BATCHALLOCATIONS.*','ALLINVENTORYENTRIES.ORDERALLOCATIONS.*','ALLLEDGERENTRIES.BILLALLOCATIONS.*'])assert.ok(request.includes(`<NATIVEMETHOD>${method}</NATIVEMETHOD>`));
  assert.throws(()=>collectionRequest('Co','detail','1 OR 1=1'));
});
test('index honors type/date/number scope and ignores CMPINFO counters',()=>{
  const envelope='<ENVELOPE><CMPINFO><VOUCHER>99</VOUCHER></CMPINFO>'+xml(fixture())+'</ENVELOPE>';
  const config={voucherTypes:['Delivery Challan'],fromDate:'2026-10-01',toDate:'2026-10-31',voucherNumbers:[]};
  assert.equal(records(envelope,'VOUCHER').length,1);
  const selected=selectIndex(envelope,config);assert.equal(selected.length,1);
  assert.equal(selectIndex(envelope,{...config,voucherTypes:['GST SALE']}).length,0);
  assert.equal(selectIndex(envelope,{...config,toDate:'2026-10-22'}).length,0);
  assert.equal(selectIndex(envelope,{...config,voucherNumbers:['2410/2026-27']}).length,0);
  assert.equal(validateDetail(envelope,selected[0]),xml(fixture()));
  assert.throws(()=>validateDetail(envelope,{...selected[0],alterId:'99'}),/changed/);
  assert.throws(()=>selectIndex(envelope.replace('</ENVELOPE>',xml(fixture())+'</ENVELOPE>'),config),/Duplicate/);
});
test('mapping retains nested multiline description, repeated items, allocations and unmapped fields',()=>{
  const r=runtime(),parsed=r.ctx.parseVoucher_(r.payload());
  assert.equal(parsed.rows.Items.length,2);
  assert.equal(parsed.rows.Items[0][4],'PREMIUM BOTTLE BOX\n7 B X 120\nS.No 2293, JOB:- 1118');
  assert.equal(parsed.rows.Items[0][13],'1118');assert.equal(parsed.rows.Items[0][14],'2293');
  assert.equal(parsed.rows.Items[1][14],'2292');
  assert.equal(parsed.rows.Batches.length,2);assert.equal(parsed.rows.Orders[0][4],'00042');
  assert.equal(parsed.rows.Vouchers[0][25],'1640');assert.equal(parsed.rows.Vouchers[0][27],'HR69E7010');
  assert.ok(parsed.rows.AllFields.some(row=>row[2].includes('UNKNOWNFIELD')&&row[4].startsWith('=')));
  assert.ok(parsed.rows.AllFields.some(row=>row[4]==='श्री राम वंदना'));
  assert.ok(parsed.rows.AllFields.some(row=>row[2].endsWith('/@kind')&&row[4]==='custom'));
});
test('blank item description warns and does not inherit a header JOB',()=>{
  const r=runtime();r.setRoot(node('VOUCHER','',[...fixture({second:false}).getChildren().filter(n=>n.getName()!=='ALLINVENTORYENTRIES.LIST'),item([])]));
  const parsed=r.ctx.parseVoucher_(r.payload());assert.equal(parsed.rows.Items[0][13],'');assert.ok(parsed.warnings.some(w=>w.includes('description missing')));
});
test('token/identity checks prevent writes; identical retry is idempotent; changed voucher replaces rows',()=>{
  const r=runtime(),p=r.payload();
  assert.equal(r.post({...p,token:'wrong'}).ok,false);assert.equal(r.sheets.size,0);
  assert.equal(r.post({...p,guid:'wrong'}).ok,false);assert.equal(r.sheets.size,0);
  assert.equal(r.post(p).status,'SAVED');assert.equal(r.sheets.get('Items').rows.length,3);
  assert.equal(r.post(p).status,'UNCHANGED');assert.equal(r.sheets.get('Items').rows.length,3);assert.equal(r.files.size,1);
  const fieldRow=r.sheets.get('AllFields').rows.find(row=>row[2]?.includes('UNKNOWNFIELD'));
  assert.ok(fieldRow[4].startsWith("'="));
  r.setRoot(fixture({alterId:'13',second:false}));assert.equal(r.post(r.payload()).status,'SAVED');assert.equal(r.sheets.get('Items').rows.length,2);
  r.setRoot(fixture());assert.match(r.post(r.payload()).error,/Older ALTERID/);
});
test('partial write is not completed and rerun repairs it without duplicate rows',()=>{
  const r=runtime();assert.equal(r.post(r.payload()).status,'SAVED');
  r.setRoot(fixture({alterId:'13',second:false}));r.sheets.get('Ledgers').failNext=true;
  assert.equal(r.post(r.payload()).ok,false);assert.equal(r.sheets.get('_SyncState').rows.length,1);
  assert.equal(r.post(r.payload()).status,'SAVED');assert.equal(r.sheets.get('Items').rows.length,2);assert.equal(r.sheets.get('Ledgers').rows.length,2);
});
test('Tally control references are removed only in parsing copy; original hash stays exact',()=>{
  const r=runtime(),p=r.payload();p.xml=p.xml.replace('</VOUCHER>','<CONTROL>&#4;</CONTROL></VOUCHER>');
  const parsed=r.ctx.parseVoucher_(p);assert.ok(parsed.warnings.some(w=>w.includes('control characters')));
  assert.equal(parsed.hash,createHash('sha256').update(p.xml).digest('hex'));
});
