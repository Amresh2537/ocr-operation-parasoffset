/* Paste this complete file into a Sheet-bound Apps Script project. Run setup first. */
var TABLES = {
  Vouchers: ['Key','Company','CompanyGUID','VoucherGUID','MasterID','ALTERID','Type','Number','Date','Party','Reference','Narration','Optional','Cancelled','Buyer','BuyerAddress','BuyerGSTIN','Consignee','ConsigneeAddress','ConsigneeGSTIN','PlaceOfSupply','PONumber','PODate','PaymentTerms','DeliveryTerms','DispatchDocNo','DeliveryNoteDate','Vehicle','DispatchThrough','Destination','LRNumber','LRDate','EWayBill','IRN','AckNumber','AckDate','PartyAmount','ItemAmountSum','Warnings','RawXML','SHA256','FetchedAt'],
  Items: ['Key','VoucherNumber','Line','Item','Description','ActualQty','BilledQty','Rate','RateUnit','Discount','Amount','HSN_SAC','GSTRates','JOBReferences','SerialReferences','LOTReferences','ISBN','OrderNumbers','TrackingNumbers','RawXML'],
  Ledgers: ['Key','VoucherNumber','Line','Ledger','Amount','TaxRate','IsPartyLedger','RawXML'],
  Batches: ['Key','VoucherNumber','ItemLine','Allocation','Godown','Batch','ActualQty','BilledQty','Amount','OrderNo','TrackingNumber','RawXML'],
  Orders: ['Key','VoucherNumber','ItemLine','Allocation','OrderNo','OrderDate','DueDate','ActualQty','BilledQty','Amount','RawXML'],
  AllFields: ['Key','VoucherNumber','XMLPath','ValuePart','Value'],
  SyncLog: ['Time','Key','Number','Status','Detail'],
  _SyncState: ['Key','SHA256','ALTERID','RawXML','CompletedAt']
};

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open Extensions > Apps Script from the destination Google Sheet.');
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());
  if (!props.getProperty('SYNC_TOKEN')) props.setProperty('SYNC_TOKEN', Utilities.getUuid() + Utilities.getUuid());
  if (!props.getProperty('XML_FOLDER_ID')) props.setProperty('XML_FOLDER_ID', DriveApp.createFolder('Tally XML - ' + ss.getName()).getId());
  Object.keys(TABLES).forEach(function(name) { table_(ss, name); });
  ss.getSheetByName('_SyncState').hideSheet();
  ss.toast('Ready. Copy SYNC_TOKEN from Project Settings > Script properties.');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Tally Import').addItem('Setup tabs and XML backup folder', 'setup').addToUi();
}

function doGet() { return json_({ok: true, service: 'Tally to Google Sheets', protocol: 1}); }

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var props = PropertiesService.getScriptProperties();
    var payload = JSON.parse(e.postData.contents);
    if (!props.getProperty('SYNC_TOKEN') || payload.token !== props.getProperty('SYNC_TOKEN')) throw new Error('Invalid sync token.');
    if (payload.protocol !== 1 || typeof payload.xml !== 'string' || payload.xml.length > 4000000) throw new Error('Invalid request or voucher exceeds 4 million characters.');
    if (!payload.company || !payload.companyGuid) throw new Error('Company identity required.');
    lock.waitLock(20000);
    var parsed = parseVoucher_(payload);
    if (parsed.guid !== payload.guid || parsed.alterId !== String(payload.alterId)) throw new Error('Voucher identity/version mismatch.');
    var ss = SpreadsheetApp.openById(props.getProperty('SPREADSHEET_ID'));
    var state = table_(ss, '_SyncState');
    var old = findState_(state, parsed.key);
    if (old && old[1] === parsed.hash) return json_({ok:true, key:parsed.key, guid:parsed.guid, sha256:parsed.hash, status:'UNCHANGED'});
    if (old && Number(old[2]) > Number(parsed.alterId)) throw new Error('Older ALTERID cannot replace a newer voucher.');
    // Keep the exact original XML in Drive, including Tally-specific control references.
    var folder = DriveApp.getFolderById(props.getProperty('XML_FOLDER_ID'));
    var filename = parsed.hash + '.xml';
    var files = folder.getFilesByName(filename);
    var file = files.hasNext() ? files.next() : folder.createFile(Utilities.newBlob(payload.xml, 'application/xml', filename));
    parsed.rows.Vouchers[0][TABLES.Vouchers.indexOf('RawXML')] = file.getUrl();
    ['Items','Ledgers','Batches','Orders'].forEach(function(name) {
      parsed.rows[name].forEach(function(row) { row[row.length - 1] = file.getUrl(); });
    });
    // Invalidate completion BEFORE replacing rows. Retrying repairs an interrupted write.
    removeKey_(state, parsed.key);
    SpreadsheetApp.flush();
    Object.keys(parsed.rows).forEach(function(name) {
      var sheet = table_(ss, name);
      removeKey_(sheet, parsed.key);
      append_(sheet, parsed.rows[name]);
    });
    SpreadsheetApp.flush();
    append_(state, [[parsed.key,parsed.hash,parsed.alterId,file.getUrl(),new Date().toISOString()]]);
    SpreadsheetApp.flush();
    append_(table_(ss,'SyncLog'), [[new Date().toISOString(),parsed.key,parsed.number,'SAVED',parsed.warnings.join('; ')]]);
    return json_({ok:true,key:parsed.key,guid:parsed.guid,sha256:parsed.hash,status:'SAVED',items:parsed.rows.Items.length,warnings:parsed.warnings});
  } catch (error) {
    return json_({ok:false,error:String(error.message || error)});
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}

function parseVoucher_(payload) {
  // XML 1.0 rejects Tally's ASCII control references. Remove only invalid controls
  // for parsing; retain unmodified XML in Drive and report the normalization.
  var clean = payload.xml.replace(/&#(x[0-9a-f]+|\d+);/gi, function(match, code) {
    var n = code.charAt(0).toLowerCase() === 'x' ? parseInt(code.slice(1),16) : Number(code);
    return n < 32 && n !== 9 && n !== 10 && n !== 13 ? '' : match;
  }).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  // Tally often declares UDF on ENVELOPE rather than on the extracted VOUCHER.
  var wrapper = XmlService.parse('<ROOT xmlns:UDF="TallyUDF">'+clean+'</ROOT>').getRootElement();
  if(wrapper.getChildren().length !== 1)throw new Error('Exactly one voucher required.');
  var root = wrapper.getChildren()[0];
  if (root.getName() !== 'VOUCHER') throw new Error('One VOUCHER XML element required.');
  var guid = one_(root,['GUID']) || attribute_(root,'REMOTEID');
  var alterId = one_(root,['ALTERID']);
  var number = one_(root,['VOUCHERNUMBER']);
  if (!guid || !number || !/^\d+$/.test(alterId)) throw new Error('Voucher GUID, number or ALTERID missing.');
  var key = JSON.stringify([payload.companyGuid, guid]);
  var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,payload.xml,Utilities.Charset.UTF_8).map(function(n){return ('0'+((n+256)%256).toString(16)).slice(-2);}).join('');
  var rows = {Vouchers:[],Items:[],Ledgers:[],Batches:[],Orders:[],AllFields:[]};
  var warnings = [];
  if (clean !== payload.xml) warnings.push('Tally control characters normalized for Sheet parsing; original XML retained');
  var items = children_(root,['ALLINVENTORYENTRIES.LIST','INVENTORYENTRIES.LIST']);
  var ledgers = children_(root,['ALLLEDGERENTRIES.LIST','LEDGERENTRIES.LIST']);
  var itemSum = 0;
  items.forEach(function(item,i) {
    var descriptions = deepValues_(item,['BASICUSERDESCRIPTION']);
    if(!descriptions.length)descriptions = values_(item,['NARRATION']);
    var description = descriptions.join('\n');
    var evidence = description; // Never assign a sibling item's JOB or serial.
    if (!description) warnings.push('Item '+(i+1)+': description missing in Tally XML');
    var amount = one_(item,['AMOUNT']);
    if (amount && isFinite(Number(amount.replace(/,/g,'')))) itemSum += Number(amount.replace(/,/g,''));
    rows.Items.push([key,number,i+1,one_(item,['STOCKITEMNAME']),description,one_(item,['ACTUALQTY']),one_(item,['BILLEDQTY']),one_(item,['RATE']),one_(item,['RATEUNIT']),one_(item,['DISCOUNT']),amount,
      deepOne_(item,['GSTHSNNAME','HSNCODE','SACCODE','HSN']),deepValues_(item,['GSTRATE','RATEOFINVOICETAX','GSTRATEVALUATIONTYPE']).join('\n'),
      refs_(evidence,/\b(?:JOB|JC)\s*(?:NO\.?)?\s*[:;#.\-]*\s*(\d+)/gi),refs_(evidence,/\bS\.?\s*NO\.?\s*[:;#.\-]*\s*([A-Z0-9/-]+)/gi),refs_(evidence,/\bLOT\s*(?:NO\.?)?\s*[:;#.\-]*\s*([A-Z0-9/-]+)/gi),refs_(evidence,/\bISBN\s*[:#\-]*\s*([\d-]+)/gi),deepValues_(item,['ORDERNO']).join('\n'),deepValues_(item,['TRACKINGNUMBER']).join('\n'),'']);
    descendants_(item,['BATCHALLOCATIONS.LIST']).forEach(function(batch,j) {
      rows.Batches.push([key,number,i+1,j+1,one_(batch,['GODOWNNAME']),one_(batch,['BATCHNAME']),one_(batch,['ACTUALQTY']),one_(batch,['BILLEDQTY']),one_(batch,['AMOUNT']),one_(batch,['ORDERNO']),one_(batch,['TRACKINGNUMBER']),'']);
    });
    descendants_(item,['ORDERALLOCATIONS.LIST']).forEach(function(order,j) {
      rows.Orders.push([key,number,i+1,j+1,one_(order,['ORDERNO']),one_(order,['ORDERDATE']),one_(order,['ORDERDUEDATE','DUEDATE']),one_(order,['ACTUALQTY']),one_(order,['BILLEDQTY']),one_(order,['AMOUNT']),'']);
    });
  });
  ledgers.forEach(function(ledger,i) {
    rows.Ledgers.push([key,number,i+1,one_(ledger,['LEDGERNAME']),one_(ledger,['AMOUNT']),one_(ledger,['RATEOFINVOICETAX']),one_(ledger,['ISPARTYLEDGER']),'']);
  });
  if (!items.length) warnings.push('No inventory items returned; check voucher kind and fetch methods');
  var party = ledgers.filter(function(l){return /^yes$/i.test(one_(l,['ISPARTYLEDGER']));}).map(function(l){return one_(l,['AMOUNT']);}).join('\n');
  rows.Vouchers.push([key,payload.company,payload.companyGuid,guid,one_(root,['MASTERID']),alterId,one_(root,['VOUCHERTYPENAME']),number,one_(root,['DATE']),one_(root,['PARTYLEDGERNAME']),one_(root,['REFERENCE']),one_(root,['NARRATION']),one_(root,['ISOPTIONAL']),one_(root,['ISCANCELLED']),
    one_(root,['BASICBUYERNAME','PARTYLEDGERNAME']),deepValues_(root,['BASICBUYERADDRESS','ADDRESS']).join('\n'),one_(root,['PARTYGSTIN','BASICBUYERSSALESTAXNO']),one_(root,['CONSIGNEENAME','CONSIGNEEMAILINGNAME','BASICSHIPTONAME']),deepValues_(root,['CONSIGNEEADDRESS']).join('\n'),one_(root,['CONSIGNEEGSTIN']),one_(root,['PLACEOFSUPPLY']),one_(root,['BASICORDERREF','BASICPURCHASEORDERNO']),one_(root,['BASICORDERDATE']),one_(root,['BASICDUEDATEOFPYMT','BASICTERMSOFPAYMENT']),deepValues_(root,['BASICORDERTERMS']).join('\n'),one_(root,['BASICSHIPDOCUMENTNO','DISPATCHDOCNO','CHALLANNO']),one_(root,['BASICSHIPPINGDATE']),deepOne_(root,['BASICSHIPVESSELNO','VEHICLENO','VEHICLENUMBER']),one_(root,['BASICSHIPPEDBY']),one_(root,['BASICFINALDESTINATION']),one_(root,['BASICLRNUMBER','LRNUMBER']),one_(root,['BASICLRDATE','LRDATE']),deepOne_(root,['EWAYBILLNUMBER','EWAYBILLNO']),deepOne_(root,['IRN']),deepOne_(root,['ACKNO','ACKNUMBER','IRNACKNO']),deepOne_(root,['ACKDATE','IRNACKDATE']),party,String(itemSum),warnings.join('; '),'',hash,payload.fetchedAt || new Date().toISOString()]);
  flatten_(root,'/VOUCHER',function(path,value) {
    // Split oversized cells without dropping text. Paths and part numbers reassemble it.
    var parts = String(value).match(/[\s\S]{1,30000}/g) || [''];
    parts.forEach(function(part,i){rows.AllFields.push([key,number,path,i+1,part]);});
  });
  Object.keys(rows).forEach(function(name){rows[name].forEach(function(row){if(row.length !== TABLES[name].length) throw new Error('Internal column mismatch: '+name);row.forEach(function(value){if(String(value).length>45000) throw new Error('Mapped cell too long; original voucher remains in local backup.');});});});
  return {key:key,guid:guid,alterId:alterId,number:number,hash:hash,rows:rows,warnings:warnings};
}

function attribute_(node,name) { var a=node.getAttribute(name);return a?a.getValue():''; }
function children_(node,names) { return node.getChildren().filter(function(n){return names.indexOf(n.getName())>=0;}); }
function descendants_(node,names) { var out=[];node.getChildren().forEach(function(n){if(names.indexOf(n.getName())>=0)out.push(n);out=out.concat(descendants_(n,names));});return out; }
function values_(node,names) { return children_(node,names).map(function(n){return n.getText().trim();}).filter(Boolean); }
function one_(node,names) { for(var i=0;i<names.length;i++){var values=values_(node,[names[i]]);if(values.length)return values[0];}return ''; }
function deepValues_(node,names) { return descendants_(node,names).map(function(n){return n.getText().trim();}).filter(Boolean); }
function deepOne_(node,names) { for(var i=0;i<names.length;i++){var values=deepValues_(node,[names[i]]);if(values.length)return values[0];}return ''; }
function refs_(text,pattern) { var out=[],m;while((m=pattern.exec(text))!==null)if(out.indexOf(m[1])<0)out.push(m[1]);return out.join('\n'); }
function flatten_(node,path,emit) {
  node.getAttributes().forEach(function(a){emit(path+'/@'+a.getName(),a.getValue());});
  var children=node.getChildren();
  if(!children.length) emit(path,node.getText());
  else {
    if(node.getText().trim())emit(path+'/#text',node.getText());
    var counts={};children.forEach(function(n){var name=n.getName();counts[name]=(counts[name]||0)+1;flatten_(n,path+'/'+name+'['+counts[name]+']',emit);});
  }
}
function table_(ss,name) {
  var sheet=ss.getSheetByName(name)||ss.insertSheet(name),headers=TABLES[name];
  if(sheet.getMaxColumns()<headers.length)sheet.insertColumnsAfter(sheet.getMaxColumns(),headers.length-sheet.getMaxColumns());
  if(!sheet.getLastRow()){
    sheet.getRange(1,1,1,headers.length).setValues([headers]).setBackground('#17365D').setFontColor('#FFFFFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else if(JSON.stringify(sheet.getRange(1,1,1,headers.length).getValues()[0])!==JSON.stringify(headers))throw new Error('Unexpected headers in '+name+'. Use a fresh Sheet or restore headers.');
  return sheet;
}
function findState_(sheet,key) { if(sheet.getLastRow()<2)return null;return sheet.getRange(2,1,sheet.getLastRow()-1,TABLES._SyncState.length).getValues().filter(function(r){return r[0]===key;})[0]||null; }
function removeKey_(sheet,key) {
  if(sheet.getLastRow()<2)return;
  var values=sheet.getRange(2,1,sheet.getLastRow()-1,1).getValues();
  for(var end=values.length-1;end>=0;end--){if(values[end][0]!==key)continue;var start=end;while(start>0&&values[start-1][0]===key)start--;sheet.deleteRows(start+2,end-start+1);end=start;}
}
function append_(sheet,rows) {
  if(!rows.length)return;
  var start=sheet.getLastRow()+1,needed=start+rows.length-1;
  if(sheet.getMaxRows()<needed)sheet.insertRowsAfter(sheet.getMaxRows(),needed-sheet.getMaxRows());
  var safe=rows.map(function(row){return row.map(function(v){var s=String(v==null?'':v);return /^[=+\-@']/.test(s)?"'"+s:s;});});
  sheet.getRange(start,1,rows.length,rows[0].length).setNumberFormat('@').setValues(safe).setVerticalAlignment('top');
}
function json_(value) { return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON); }
