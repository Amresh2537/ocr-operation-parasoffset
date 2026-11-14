import { dispatchReviewSummary } from '@/lib/dispatch-review-summary.mjs';
import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';

export default function DispatchReviewSummary({ row, writesEnabled }) {
  const review = dispatchReviewSummary(row);
  const posting = dispatchPostingStatus(row);
  return <section className="dispatch-review-overview" aria-label="Tally to ERP review">
    <div className="dispatch-review-overview-head"><div><p>SOURCE → AUTOMATIC MATCHING → ERP</p><h3>{posting.title}</h3><span>{posting.reason}</span></div><span className={`dispatch-status ${review.completed ? 'success' : 'warning'}`}>{posting.state.replaceAll('_', ' ')}</span></div>
    <div className="dispatch-review-stages">
      <article><span className="dispatch-stage-label">1 · RECEIVED FROM TALLY</span><h4>{review.charge ? 'Charge line · no physical dispatch' : row.quantityRole === 'accounting_only' ? 'Accounting record · item details absent' : 'Source details mapped'}</h4><dl>{review.source.map(field=><div key={field.label} className={!field.available&&field.required?'missing':''}><dt>{field.label}{!field.required&&<small>Optional</small>}</dt><dd>{field.available?String(field.value):field.required?'Missing from source':'Not supplied'}</dd></div>)}</dl><p>Optional blanks do not block posting by themselves.</p></article>
      <article><span className="dispatch-stage-label">2 · WHY NOT PUSHED / WHAT TO FIX</span><h4>{posting.blockers.length ? `${posting.blockers.length} issues to resolve` : posting.title}</h4>{posting.missingFields.length>0&&<p><strong>Missing:</strong> {posting.missingFields.join(', ')}</p>}{posting.blockers.length?<ul>{posting.blockers.map(item=><li key={item.reason}><p>{item.reason}</p><p><strong>What to do:</strong> {item.action}</p></li>)}</ul>:<p>{posting.action}</p>}{posting.checkedAt&&<small>Last checked: {new Date(posting.checkedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})}</small>}</article>
      <article><span className="dispatch-stage-label">3 · ERP VERIFICATION</span><h4>{review.completed?'Recorded':posting.state==='BLOCKED'?'Waiting for the corrections listed here':writesEnabled?'Automatic queue can post matched items':'Server posting disabled'}</h4><dl><div><dt>Product / order match</dt><dd>{review.completed||review.erpMatched?'Match evidence available':'Pending ERP validation'}</dd></div><div><dt>Source DN quantity + unit</dt><dd>{review.sourceQuantityVerified?'Matched in source':'Not verified / standalone invoice'}</dd></div><div><dt>ERP duplicate / write readback</dt><dd>{review.completed?'Verified':'Pending fresh ERP checks'}</dd></div></dl><p>Corrected entries are rechecked in the background. An unresolved independent item does not stop other approved items.</p></article>
    </div>
  </section>;
}
