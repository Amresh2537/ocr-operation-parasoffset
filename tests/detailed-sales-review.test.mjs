import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceQuantityRole, verifyDetailedSalesSource } from '../src/lib/detailed-sales-source.mjs';
import { dispatchReviewSummary, dispatchSourcePostingBlock } from '../src/lib/dispatch-review-summary.mjs';

function source() {
 const values = {1:{A:'PARAS OFFSET (P) LTD'},13:{A:'2026-09-01T00:00:00',F:'1639/2026-27',G:2798}};
 return {source_sheets:[{file:'SALES (SEP).xlsx',name:'Sheet1',rows:Object.entries(values).map(([row,cells])=>({row_number:Number(row),cells:Object.fromEntries(Object.entries(cells).map(([key,value])=>[key,{value}]))}))}],invoices:[{record_id:'sep-row-13',source_file:'SALES (SEP).xlsx',month:'2026-09',invoice_date:'2026-09-01',invoice_number:'1639/2026-27',invoice_total:2798,job_numbers:[],items:[],sources:[{file:'SALES (SEP).xlsx',sheet:'Sheet1',row:13}]}]};
}
test('raw September ledger identity and total are verified without using repeated October fields',()=>{
 const input=source();assert.deepEqual(verifyDetailedSalesSource(input).errors,[]);
 input.invoices[0].job_numbers=['1208'];assert.match(verifyDetailedSalesSource(input).errors.join(' '),/copied fields/);
});
test('a changed invoice number, date, company or total is rejected despite any verified label',()=>{
 for(const mutate of [i=>i.invoices[0].invoice_number='wrong',i=>i.invoices[0].invoice_date='2026-09-02',i=>i.invoices[0].invoice_total=1,i=>i.source_sheets[0].rows[0].cells.A.value='Other company']) {
  const input=source();input.invoices[0].quantity_verification='verified';mutate(input);assert.ok(verifyDetailedSalesSource(input).errors.length>0);
 }
});
test('duplicate source identities are rejected; incomplete accounting records stay unverified',()=>{
 const input=source();input.invoices.push(structuredClone(input.invoices[0]));assert.match(verifyDetailedSalesSource(input).errors.join(' '),/Duplicate source/);
 assert.equal(verifyDetailedSalesSource(source()).invoices[0].context.physicalQuantity,null);
});
test('physical printing is distinct from charges even when both have identical quantities',()=>{
 assert.equal(sourceQuantityRole('PRINTING CHARGES FOR :- JOB WORK'),'main_item_candidate');
 for(const label of ['Bundle','GRANING CHARGES','Exposing (New CTP 18%)','SPOT UV CHARGES','SPOT U.V','FRAME CHAGRES'])assert.equal(sourceQuantityRole(label),'charge_only');
 assert.equal(sourceQuantityRole('Unknown item'),null);
});
test('optional PO, LOT, GSTIN and S.No absence alone does not add missing-source holds',()=>{
 const row={voucherNumber:'A',voucherDate:'2026-10-01',partyName:'Buyer',itemName:'Product',challanNo:'DN',quantity:10,unit:'Nos',automaticMatch:{orderId:1}};
 const result=dispatchReviewSummary(row);assert.ok(result.optionalMissing.includes('PO'));assert.equal(result.reasons.length,0);
});
test('ambiguous item references remain visible and source DN match does not claim ERP verification',()=>{
 const result=dispatchReviewSummary({detailedJsonMapping:{evidence:{jobNumbers:['12','13'],serialNumbers:['20','21'],allocationRequired:true}},invoiceContext:{quantityVerification:'source_dn_quantity_match'}});
 assert.ok(result.reasons.some(r=>r.category==='Ambiguous allocation'));assert.equal(result.sourceQuantityVerified,true);assert.equal(result.erpMatched,false);
});
test('review holds, charges and accounting records cannot dispatch physical quantities',()=>{
 for(const row of [{reviewHold:{reason:'approval pending'},quantityRole:'physical_item'},{quantityRole:'charge_only'},{quantityRole:'accounting_only'}])assert.ok(dispatchSourcePostingBlock(row));
 assert.equal(dispatchSourcePostingBlock({quantityRole:'physical_item',voucherNumber:'INV/1',voucherDate:'2026-11-18',partyName:'Buyer',itemName:'Book',quantity:10,challanNo:'1971',reviewHold:{reason:'Legacy approval'}}),null);
});
