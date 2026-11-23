const number = value => value.toLocaleString('en-IN');

export default function DispatchRegisterAnalytics({ analytics, recorded, loading, error, filtered, buyers = [] }) {
  const cards = [
    ['Total entries', 'total', 'All matching item lines', 'total'],
    ['Needs attention', 'held', 'Entries needing attention', 'held'],
    ['Missing details', 'tallyMissing', 'Complete these details', 'source'],
    ['Needs ERP check', 'erpHeld', 'Check order or quantity', 'erp'],
    ['Posted to ERP', 'posted', 'Saved by this app', 'completed'],
    ['Already in ERP', 'alreadyRecorded', 'Previously saved entries', 'completed'],
  ];
  const segments = analytics ? [
    ['Missing details', analytics.tallyMissing, 'source'],
    ['Needs ERP check', analytics.erpHeld, 'erp'],
    ['Other source / review holds', analytics.otherHeld, 'held'],
    ['Recorded in ERP', analytics.completed, 'completed'],
    ['Other entries', analytics.remaining, 'remaining'],
  ] : [];
  return <section className="dispatch-analytics" aria-label="Filtered dispatch analytics" aria-busy={loading}>
    <div className="dispatch-analytics-head"><div><p>DISPATCH OVERVIEW</p><h2>{filtered ? 'Your filtered entries, at a glance' : 'Your dispatch entries, at a glance'}</h2></div><span role="status">{loading ? 'Updating counts…' : error ? 'Counts unavailable' : 'All matching pages included'}</span></div>
    {buyers.length > 0 && <p className="dispatch-analytics-scope">Buyer / Party: {buyers.length <= 3 ? buyers.join(' · ') : `${buyers.slice(0, 2).join(' · ')} and ${buyers.length - 2} more`}</p>}
    <div className="dispatch-analytics-cards">{cards.map(([label, key, help, tone]) => <article key={key} className={`dispatch-analytics-card ${tone}`}><span>{label}</span><strong>{['posted', 'alreadyRecorded'].includes(key) ? recorded ? number(recorded[key]) : '—' : analytics ? number(analytics[key]) : '—'}</strong><small>{help}</small></article>)}</div>
    <p className="dispatch-analytics-scope">Counts cover all matching pages. ERP totals also include completed entries; changing status or attention filters only changes the first four counts.</p>
    {analytics && <details className="dispatch-analytics-breakdown"><summary>View selected-list breakdown · {number(analytics.total)} entries</summary>
      <div className="dispatch-analytics-bar" aria-hidden="true">{segments.filter(([, count]) => count > 0).map(([label, count, tone]) => <span key={label} className={tone} style={{ flex: count }} title={`${label}: ${number(count)}`} />)}</div>
      <div className="dispatch-analytics-legend">{segments.map(([label, count, tone]) => <span key={label}><i className={tone} /><span>{label}</span><b>{number(count)}</b></span>)}</div>
      <p>{analytics.total === 0 ? 'No entries match the selected filters.' : `${analytics.total ? Math.round(analytics.held / analytics.total * 100) : 0}% of matching entries need attention. Total held includes missing Tally fields, ERP holds and other source/review holds; each entry is counted once.`}</p>
    </details>}
    {!analytics && error && <p className="dispatch-inline-error">Analytics could not load. Use Refresh data to retry.</p>}
  </section>;
}
