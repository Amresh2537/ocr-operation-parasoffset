import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';
import { dispatchHoldReason } from '@/lib/dispatch-hold-reason.mjs';

export default function DispatchReviewSummary({ row, writesEnabled }) {
  const posting = dispatchPostingStatus(row);
  const hold = dispatchHoldReason(row);
  const reconciliation = row.tallyJsonEvidence || row.tallyRecoEvidence;
  const blockers = [...new Map(posting.blockers.map(item => [item.reason, item])).values()];
  return <section className="dispatch-review-status" aria-label="Review checks">
    {reconciliation?.conflicts?.length > 0 && <p role="alert">{reconciliation.conflicts.length} source differences need review. Open source reconciliation changes below.</p>}
    {reconciliation && <details className="dispatch-reconciliation-evidence"><summary>Source reconciliation changes</summary>
      <p>{reconciliation.changes?.length || 0} fields updated from {reconciliation.fileName}.</p>
      {reconciliation.changes?.length > 0 && <ul>{reconciliation.changes.map(change => <li key={change.field}>{change.field}: {String(change.before ?? 'Missing')} → {String(change.after)}</li>)}</ul>}
      {reconciliation.conflicts?.length > 0 && <><h4>Differences retained for review</h4><ul>{reconciliation.conflicts.map(conflict => <li key={conflict.field}>{conflict.field}: existing {String(conflict.existing)}; new export {String(conflict.incoming)}.</li>)}</ul></>}
    </details>}
    <h4>{hold.label || posting.title}</h4>
    {blockers.length ? <ul className="dispatch-review-blockers">{blockers.map(item => <li key={item.reason}><p>{item.reason}</p><p><strong>What to do:</strong> {item.action}</p></li>)}</ul>
      : <p>{posting.action}</p>}
    {!blockers.length && ['VERIFYING', 'HELD'].includes(posting.state) && <p>{posting.reason}</p>}
    {posting.checkedAt && <small>Last checked: {new Date(posting.checkedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</small>}
    {!writesEnabled && posting.state === 'QUEUED' && <p>ERP posting is disabled on this server. You can save corrections here.</p>}
  </section>;
}
