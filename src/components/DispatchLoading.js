export default function DispatchLoading({ label = 'Loading dispatch data…', compact = false }) {
  return <section className={`dispatch-loader${compact ? ' compact' : ''}`} role="status" aria-live="polite" aria-busy="true" aria-label={label}>
    <div className="dispatch-loader-heading"><span className="dispatch-loader-spinner" aria-hidden="true" /><div><strong>{label}</strong><p>Fetching the latest dispatch records.</p></div></div>
    {!compact ? <div className="dispatch-loader-skeleton" aria-hidden="true"><span /><span /><span /><span /></div> : null}
  </section>;
}
