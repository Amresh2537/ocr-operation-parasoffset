import { syncHistoryCopy } from '@/lib/dispatch-sync-history-copy.mjs';

const dateTime = value => value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) : 'Not yet';
const date = value => value ? new Date(`${value}T00:00:00+05:30`).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }) : 'Unavailable';

export default function DispatchSyncHistory({ health, runs = [] }) {
  const records = Array.isArray(runs) ? runs : [];
  const summaries = records.filter(run => run && typeof run.receivedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(run.receivedDate));
  const status = health?.status || 'WAITING';
  const copy = syncHistoryCopy[health?.reason] || syncHistoryCopy[status] || syncHistoryCopy.WAITING;
  return <>
    <section className={`dispatch-health-banner dispatch-health-compact ${status === 'ATTENTION' ? 'failed' : status === 'WAITING' ? 'waiting' : 'healthy'}`}>
      <div className="dispatch-health-copy"><p>LIVE OPERATIONS</p><h2>{copy.title}</h2><span>{copy.description} Last checked: {dateTime(health?.lastCheckedAt)}. Last completed check: {dateTime(health?.lastCompletedAt)}.{health?.remaining != null && ` Pending documents: ${health.remaining}.`}{health?.invalidDocuments > 0 && ` Source documents needing repair: ${health.invalidDocuments}.`}</span></div>
      <div className="dispatch-health-state"><i /><span><small>SYNC HEALTH</small><b>{copy.label}</b></span></div>
    </section>
    <section className="dispatch-card">
      <div className="dispatch-card-head"><div><p>DAILY SUMMARY</p><h2>Data received</h2></div><span>Automatic sync</span></div>
      <p className="dispatch-register-help">Latest 30 received days. Includes new and updated invoices and challans, counted once per day.</p>
      <div className="dispatch-pipeline-table"><table><thead><tr><th>Received on</th><th>Invoices / challans received</th><th>Document dates from</th><th>Document dates to</th><th>Review at last update</th></tr></thead><tbody>
        {summaries.length ? summaries.map(run => <tr key={run.id}><td>{date(run.receivedDate)}</td><td><strong>{Number.isSafeInteger(run.documentsReceived) && run.documentsReceived >= 0 ? run.documentsReceived.toLocaleString('en-IN') : 'Unavailable'}</strong></td><td>{date(run.fromDate)}</td><td>{date(run.toDate)}</td><td>{run.reviewCount ? <span className="dispatch-status warning">{run.reviewCount} documents</span> : <span className="dispatch-status success">None</span>}</td></tr>) : <tr><td colSpan="5">{records.length ? 'Summary data is unavailable. Select Refresh data to reload.' : 'No data received yet.'}</td></tr>}
      </tbody></table></div>
    </section>
  </>;
}
