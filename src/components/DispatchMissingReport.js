"use client";

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import DispatchPartyFilter from '@/components/DispatchPartyFilter';
import { requestJson } from '@/lib/client-request.mjs';

const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export default function DispatchMissingReport({ onReview, revision = 0 }) {
  const [filters, setFilters] = useState(() => ({ from: `${today().slice(0, 4)}-${today().slice(5, 7)}-01`, to: today(), type: 'both', parties: [] }));
  const [details, setDetails] = useState(false);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState('');
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const change = (key, value) => { sequence.current++; setFilters(current => ({ ...current, [key]: value })); setReport(null); setError(''); setDownloaded(''); };
  const preview = async (page = 1) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const request = ++sequence.current;
    setBusy(true); setError(''); setDownloaded('');
    try {
      const result = await requestJson('/api/dispatch/missing-report', { method: 'POST', timeoutMs: 200000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...filters, page }) });
      if (sequence.current === request) setReport(result);
    } catch (error) { if (sequence.current === request) { setReport(null); setError(error.message); } }
    finally { inFlight.current = false; setBusy(false); }
  };
  const refresh = useEffectEvent(() => { if (report) void preview(report.page); });
  useEffect(() => {
    const timer = setTimeout(() => refresh(), 0);
    return () => clearTimeout(timer);
  }, [revision]);
  const download = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(''); setDownloaded('');
    try {
      const response = await fetch('/api/dispatch/missing-report', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(200000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...filters, details, download: true }) });
      if (!response.ok) { const result = await response.json(); throw new Error(result.error || 'Download failed.'); }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = `missing-entries-${filters.from}-to-${filters.to}${details ? '-with-details' : ''}.csv`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded('CSV downloaded. You can open it in Excel. It includes all matching pages after a fresh ERP comparison at download time.');
    } catch (error) { setError(error.message); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <section className="dispatch-card dispatch-wide-card dispatch-missing-report" aria-label="Missing invoices and delivery notes">
    <div className="dispatch-card-head"><div><h2>Missing invoices &amp; delivery notes</h2><p>Choose clients and dates to find entries still needing ERP entry or review.</p></div></div>
    <form onSubmit={event => { event.preventDefault(); preview(); }}>
      <fieldset disabled={busy} className="dispatch-missing-report-filters">
        <legend>Report filters</legend>
        <DispatchPartyFilter selected={filters.parties} onChange={values => change('parties', values)} includeHistory />
        <label>From date<input type="date" required value={filters.from} max={filters.to || undefined} onChange={event => change('from', event.target.value)} /></label>
        <label>To date<input type="date" required value={filters.to} min={filters.from || undefined} onChange={event => change('to', event.target.value)} /></label>
        <label>Documents<select value={filters.type} onChange={event => change('type', event.target.value)}><option value="both">Invoices &amp; delivery notes</option><option value="invoice">Invoices only</option><option value="delivery">Delivery notes only</option></select></label>
        <button type="submit">{busy ? 'Checking ERP…' : 'Check ERP & show list'}</button>
      </fieldset>
    </form>
    <p className="dispatch-missing-report-note">{filters.parties.length ? `${filters.parties.length} clients selected.` : 'All clients selected.'} Dates use the invoice or delivery note date. Previous financial years are supported when their source data has been imported.</p>
    <div className="dispatch-missing-report-download">
      <label><input type="checkbox" checked={details} disabled={busy} onChange={event => setDetails(event.target.checked)} /> With details</label>
      <span>{details ? 'One row per item, including entered items and charges for context: description, quantity, rate, amount, challan and available JC / S.No.' : 'One row per document with its status and pending-entry reason.'}</span>
      <button type="button" disabled={busy || !report?.total} onClick={download}>Download {details ? 'with details' : 'list'} (CSV)</button>
    </div>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
    {downloaded && <p role="status">{downloaded}</p>}
    {report ? <>
      <div className="dispatch-missing-report-counts" aria-label="Document counts">{Object.entries(report.counts).map(([status, count]) => <div key={status}><span>{status}</span><strong>{count.toLocaleString('en-IN')}</strong></div>)}</div>
      <p className="dispatch-missing-report-note">{report.note} {report.sourceRange ? `Imported documents in this selection: ${report.sourceRange.from} to ${report.sourceRange.to}.` : 'No imported documents found for this selection.'}</p>
      <p className="dispatch-missing-report-note">Last checked shows the fresh ERP comparison time. An invoice without JC / S.No is still included. A unique linked delivery can supply an unconfirmed JC / S.No suggestion in the detailed download. Use Review to confirm the exact job and year.</p>
      {report.total ? <div className="dispatch-missing-report-table"><table><thead><tr><th>Client</th><th>Document</th><th>Date / FY</th><th>Status</th><th>Items pending</th><th>Reason / last checked</th><th>Review items</th></tr></thead><tbody>
        {report.rows.map(row => <tr key={`${row.companyKey}:${row.documentId}`}><td>{row.client}<small>{row.company}</small></td><td>{row.type}<strong>{row.number}</strong></td><td>{row.date}<small>{row.financialYear}</small></td><td><span className="dispatch-missing-report-status">{row.status}</span>{row.missingReferences && <small>JC / S.No missing</small>}</td><td>{row.pendingItems} / {row.totalItems}</td><td>{row.reason}<small>{row.checkedAt ? new Date(row.checkedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'ERP check required'}</small></td><td><details><summary>Review {row.pendingItems} items</summary>{row.items.map(item => <button type="button" key={item.id} disabled={busy} onClick={() => onReview(item.id)}>{item.item || 'Open item'} · {item.state}</button>)}</details></td></tr>)}
      </tbody></table></div> : <p role="status">No pending documents found in the imported data for this selection.</p>}
      <div className="dispatch-missing-report-pagination"><span role="status">{report.total} documents · Page {report.page} of {report.pages} · Download includes all pages</span><button type="button" disabled={busy || report.page <= 1} onClick={() => preview(report.page - 1)}>Previous</button><button type="button" disabled={busy || report.page >= report.pages} onClick={() => preview(report.page + 1)}>Next</button></div>
    </> : !busy && <p>Select clients and a period, then click Show list.</p>}
  </section>;
}
