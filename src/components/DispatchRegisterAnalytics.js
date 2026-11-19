const number = value => value.toLocaleString('en-IN');

export default function DispatchRegisterAnalytics({ analytics, recorded, loading, error, filtered, buyers = [] }) {
  const cards = [
    ['Total entries', 'total', 'All matching item lines', 'total'],
    ['Total held', 'held', 'Entries needing attention', 'held'],
    ['Tally fields missing', 'tallyMissing', 'Source details to complete', 'source'],
    ['Held by ERP', 'erpHeld', 'Order, balance or verification', 'erp'],
    ['Posted to ERP', 'posted', 'New entries posted by this app', 'completed'],
    ['Already in ERP', 'alreadyRecorded', 'Existing ERP entries verified', 'completed'],
  ];
  const segments = analytics ? [
    ['Tally fields missing', analytics.tallyMissing, 'source'],
    ['Held by ERP', analytics.erpHeld, 'erp'],
    ['Other source / review holds', analytics.otherHeld, 'held'],
    ['Recorded in ERP', analytics.completed, 'completed'],
    ['Other entries', analytics.remaining, 'remaining'],
  ] : [];
  return <section className="dispatch-analytics" aria-label="Filtered dispatch analytics" aria-busy={loading}>
    <div className="dispatch-analytics-head"><div><p>DISPATCH OVERVIEW</p><h2>{filtered ? 'Your filtered entries, at a glance' : 'Your dispatch entries, at a glance'}</h2></div><span role="status">{loading ? 'Updating counts…' : error ? 'Counts unavailable' : 'All matching pages included'}</span></div>
    {buyers.length > 0 && <p className="dispatch-analytics-scope">Buyer / Party: {buyers.length <= 3 ? buyers.join(' · ') : `${buyers.slice(0, 2).join(' · ')} and ${buyers.length - 2} more`}</p>}
    <div className="dispatch-analytics-cards">{cards.map(([label, key, help, tone]) => <article key={key} className={`dispatch-analytics-card ${tone}`}><span>{label}</span><strong>{['posted', 'alreadyRecorded'].includes(key) ? recorded ? number(recorded[key]) : '—' : analytics ? number(analytics[key]) : '—'}</strong><small>{help}</small></article>)}</div>
    <p className="dispatch-analytics-scope">ERP counts follow date, client, job and search filters, including completed entries even when the list shows pending work. Status and hold filters apply to the first four cards.</p>
    {analytics && <details className="dispatch-analytics-breakdown"><summary>View selected-list breakdown · {number(analytics.total)} entries</summary>
      <div className="dispatch-analytics-bar" aria-hidden="true">{segments.filter(([, count]) => count > 0).map(([label, count, tone]) => <span key={label} className={tone} style={{ flex: count }} title={`${label}: ${number(count)}`} />)}</div>
      <div className="dispatch-analytics-legend">{segments.map(([label, count, tone]) => <span key={label}><i className={tone} /><span>{label}</span><b>{number(count)}</b></span>)}</div>
      <p>{analytics.total === 0 ? 'No entries match the selected filters.' : `${analytics.total ? Math.round(analytics.held / analytics.total * 100) : 0}% of matching entries need attention. Total held includes missing Tally fields, ERP holds and other source/review holds; each entry is counted once.`}</p>
    </details>}
    {!analytics && error && <p className="dispatch-inline-error">Analytics could not load. Use Refresh data to retry.</p>}
  </section>;
}
