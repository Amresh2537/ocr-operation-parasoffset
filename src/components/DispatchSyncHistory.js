import { syncHistoryCopy } from '@/lib/dispatch-sync-history-copy.mjs';

const dateTime = value => value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) : 'Not yet';

export default function DispatchSyncHistory({ health, runs = [] }) {
  const status = health?.status || 'WAITING';
  const copy = syncHistoryCopy[status] || syncHistoryCopy.WAITING;
  return <>
    <section className={`dispatch-health-banner dispatch-health-compact ${status === 'ATTENTION' ? 'failed' : status === 'WAITING' ? 'waiting' : 'healthy'}`}>
      <div className="dispatch-health-copy"><p>LIVE OPERATIONS</p><h2>{copy.title}</h2><span>{copy.description} Last checked: {dateTime(health?.lastCheckedAt)}. Last completed check: {dateTime(health?.lastCompletedAt)}.{health?.remaining != null && ` Pending documents: ${health.remaining}.`}</span></div>
      <div className="dispatch-health-state"><i /><span><small>SYNC HEALTH</small><b>{copy.label}</b></span></div>
    </section>
    <section className="dispatch-card">
      <div className="dispatch-card-head"><div><p>PIPELINE ACTIVITY</p><h2>Run history</h2></div><span>Automatic sync</span></div>
      <p className="dispatch-register-help">Latest 25 document updates received automatically. Each row represents one document update.</p>
      <div className="dispatch-pipeline-table"><table><thead><tr><th>Received</th><th>Activity</th><th>Lines added</th><th>Lines updated</th><th>Result</th></tr></thead><tbody>
        {runs.length ? runs.map(run => <tr key={run.id}><td>{dateTime(run.startedAt)}</td><td>Document sync</td><td>{run.newRows}</td><td>{run.changedRows}</td><td><span className={`dispatch-status ${run.status === 'REVIEW_REQUIRED' ? 'warning' : 'success'}`}>{run.status === 'REVIEW_REQUIRED' ? 'Review required' : 'Received'}</span>{run.conflictRows > 0 && <small>{run.conflictRows} lines need review</small>}</td></tr>) : <tr><td colSpan="5">No document updates received yet.</td></tr>}
      </tbody></table></div>
    </section>
  </>;
}
