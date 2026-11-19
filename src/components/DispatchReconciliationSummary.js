'use client';
import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchReconciliationSummary({ revision, onReview }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    requestJson('/api/dispatch/reconciliation').then(value => { if (active) { setReport(value); setError(''); } })
      .catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [revision]);
  if (error) return <p role="alert" className="dispatch-inline-error">Source reconciliation: {error}</p>;
  if (!report?.import) return null;
  const { summary, fileName } = report.import;
  return <section className="dispatch-card dispatch-sales-import" aria-label="Latest source reconciliation">
    <div className="dispatch-card-head"><div><p>SOURCE RECONCILIATION · {summary.period.from} TO {summary.period.to}</p><h2>Source updates verified in the database</h2><span>{fileName}</span></div><button type="button" onClick={() => onReview(summary.period)}>Review updated entries</button></div>
    <div className="dispatch-import-metrics">{[
      ['Existing items updated', summary.updatedRows], ['Missing values filled', summary.filledCells],
      ['New vouchers added', summary.newVouchers], ['New item rows', summary.newRows],
      ['Previously recorded items preserved', summary.protectedRows], ['Cancelled invoices retained', summary.cancelledVouchers],
    ].map(([label, count]) => <div key={label}><strong>{count ?? 0}</strong><span>{label}</span></div>)}</div>
    <p>{summary.matchedVouchers} existing vouchers matched. {summary.correctedCells} buyer labels corrected. Updated and new source details await review before ERP posting.</p>
    <details><summary>Fields filled and remaining gaps</summary><div className="dispatch-import-field-gaps"><div><h4>Previously blank values filled</h4>{Object.entries(summary.filledByField).map(([field, count]) => <p key={field}><b>{count}</b> {field.replace('invoiceContext.', '').replace(/([A-Z])/g, ' $1').toLowerCase()}</p>)}</div><div><h4>Required details still missing</h4>{Object.entries(summary.requiredMissingAfter).map(([field, count]) => <p key={field}><b>{count}</b> rows · {field}</p>)}<p>Dispatch Document Number is retained separately from a verified challan or linked DN.</p></div></div></details>
  </section>;
}
