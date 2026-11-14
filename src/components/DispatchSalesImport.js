'use client';
import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchSalesImport({ revision, onReview }) {
  const [report,setReport]=useState(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;requestJson('/api/dispatch/source-review').then(data=>{if(active){setReport(data);setError('');}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[revision]);
  if(error)return <p role="alert" className="dispatch-inline-error">Source review summary: {error}</p>;
  if(!report?.import)return null;
  const {summary,fileName,readbackVerified}=report.import,live=report.live;
  return <section className="dispatch-sales-import dispatch-card" aria-label="September October source review">
    <div className="dispatch-review-overview-head"><div><p>SEPTEMBER + OCTOBER 2026 · SOURCE REVIEW</p><h2>Automatic ERP processing · source exceptions</h2><span>{fileName} · {readbackVerified?'Database readback verified':'Readback pending'}</span></div><button type="button" onClick={onReview}>Open review queue</button></div>
    <div className="dispatch-import-metrics">{[['Existing invoices updated',summary.updatedInvoices],['New numbered invoices',summary.newInvoices],['Incomplete source records',summary.incompleteRecords],['Detailed item lines',summary.sourceItemLines],['Challans enriched from linked invoice',summary.linkedDnMappedLines],['Source DN quantities matched',summary.sourceDnVerifiedInvoices]].map(([label,count])=><div key={label}><strong>{count??0}</strong><span>{label}</span></div>)}</div>
    <div className="dispatch-review-stages"><article><h3>Received from Tally</h3><p>{summary.physicalItemLines} physical item lines · {summary.chargeLines} charge lines.</p><p>Charges such as Graning, Bundle and Exposing are kept separately and do not increase physical dispatch quantity.</p><p>{summary.excludedOutOfPeriod} April records excluded. {summary.undatedFragments} undated fragment retained as source evidence.</p></article>
      <article><h3>What is missing / held?</h3><ul className="dispatch-import-reasons">{Object.entries(live.categories).map(([label,count])=><li key={label}><span>{label}</span><b>{count}</b></li>)}</ul><small>Counts are review rows; an entry can have multiple reasons.</small></article>
      <article><h3>ERP posting</h3><p><strong>{Object.values(live.states).reduce((a,b)=>a+b,0)} rows in this review scope</strong></p><ul className="dispatch-import-reasons">{Object.entries(live.states).map(([label,count])=><li key={label}><span>{label.replaceAll('_',' ')}</span><b>{count}</b></li>)}</ul><p>Matched entries post automatically while automatic clean writes is enabled. Missing source details and unresolved allocations stay here with their exact reasons.</p></article></div>
    <details><summary>Missing fields — required vs optional</summary><div className="dispatch-import-field-gaps"><div><h4>Required source details</h4>{Object.entries(live.requiredMissing).map(([label,count])=><p key={label}><b>{count}</b> rows · {label}</p>)}</div><div><h4>Optional fields — blank alone does not block</h4>{Object.entries(live.optionalMissing).map(([label,count])=><p key={label}><b>{count}</b> rows · {label}</p>)}</div></div></details>
    {summary.sourceQualityIssues?.length>0&&<details><summary>Source quality notes ({summary.sourceQualityIssues.length})</summary>{summary.sourceQualityIssues.map((issue,index)=><p key={index}>{issue.file}: {issue.issue} {issue.treatment}</p>)}</details>}
  </section>;
}
