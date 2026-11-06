"use client";

import { useEffect, useState } from 'react';
import DispatchLoading from '@/components/DispatchLoading';
import { requestJson } from '@/lib/client-request.mjs';
import { fetchConnectionStatus, fetchRunLabel, fetchTime } from '@/lib/dispatch-fetch-history.mjs';

export default function DispatchFetchHistory({ onReview, onRefresh }) {
  const [data, setData] = useState(null);
  const [bridgeId, setBridgeId] = useState('');
  const [view, setView] = useState('batches');
  const [search, setSearch] = useState('');
  const [syncId, setSyncId] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const query = new URLSearchParams({ bridgeId, view, search, syncId, page: String(page) }).toString();
  const current = data?.query === query ? data : null;
  const selectedBridge = data?.connections?.find(connection => connection.bridgeId === bridgeId);
  useEffect(() => {
    const timer = setInterval(() => setRevision(value => value + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true); setError('');
      requestJson(`/api/dispatch/fetch-history?${query}`, { signal: controller.signal })
        .then(body => { if (!controller.signal.aborted) setData({ ...body, query }); })
        .catch(error => { if (!controller.signal.aborted) setError(error.message); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, revision]);
  function change(setter, value) { setter(value); setPage(1); }
  async function run(mode) {
    if (!bridgeId || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await requestJson('/api/dispatch/sync-request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bridgeId, mode }) });
      setMessage(`${result.message || 'Sync request queued.'} Target: ${bridgeId}. The bridge must be running and connected to collect this request; queued does not mean data has arrived.`);
      setRevision(value => value + 1);
      onRefresh?.();
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  function showItems(id) { setSyncId(id); setView('items'); setSearch(''); setPage(1); }
  return <div className="dispatch-fetch-history">
    <section className="dispatch-card">
      <div className="dispatch-card-head"><div><p>MANAGE · TALLY CONNECTION</p><h2>Data fetch history</h2></div><button type="button" onClick={() => setRevision(value => value + 1)} disabled={loading}>Refresh history</button></div>
      <p className="dispatch-register-help">See which computer sent data, what was received and when. All times are IST. This page refreshes every 15 seconds.</p>
      <div className="dispatch-fetch-controls">
        <label>Tally bridge / computer<select aria-label="Select Tally bridge" value={bridgeId} onChange={event => { change(setBridgeId, event.target.value); setSyncId(''); }}><option value="">All bridges — select one to run sync</option>{(data?.connections || []).map(connection => <option key={connection.id} value={connection.bridgeId}>{connection.bridgeId} · {connection.company}</option>)}</select></label>
        <button type="button" disabled={!bridgeId || busy} onClick={() => run('LIVE')}>{busy ? 'Requesting…' : 'Run sync'}</button>
      </div>
      {selectedBridge && <div className="dispatch-fetch-connection"><b>{fetchConnectionStatus(selectedBridge, new Date(data?.checkedAt || 0).getTime())}</b><span>{selectedBridge.company} · {selectedBridge.bridgeId}</span><span>Last server contact: {fetchTime(selectedBridge.updatedAt)}</span>{selectedBridge.lastBridgeError && <p className="dispatch-inline-error">Last reported error: {selectedBridge.lastBridgeError}</p>}</div>}
      <p className="dispatch-register-help">A new computer appears here after its bridge contacts this app. If it is missing, check the app URL, token and bridge window on that computer.</p>
      <details className="dispatch-fetch-advanced"><summary>Full report-only reconciliation</summary><p>Read the complete Tally history in report-only mode. This can take longer than a normal sync.</p><button type="button" disabled={!bridgeId || busy} onClick={() => run('RECONCILIATION')}>Run report-only reconciliation</button></details>
      {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
      {message && <p role="status" className="dispatch-result-message">{message}</p>}
    </section>
    {loading || (!current && !error) ? <DispatchLoading label="Loading data fetch history..." compact={Boolean(current)} /> : null}
    <div className="dispatch-fetch-stats">
      <article><span>Last completed sync check</span><strong>{current ? fetchTime(current.latestCheck?.completedAt) : error ? 'Unavailable' : 'Loading…'}</strong><small>{current?.latestCheck ? fetchRunLabel(current.latestCheck) : !current ? error ? 'History could not be loaded' : 'Loading sync history...' : 'No completed sync recorded for this selection'}</small></article>
      <article><span>Last actual data received</span><strong>{current ? fetchTime(current.latestDocument?.sourceUpdatedAt) : error ? 'Unavailable' : 'Loading…'}</strong><small>{current?.latestDocument ? `${current.latestDocument.voucherTypeName} ${current.latestDocument.voucherNumber} · ${current.latestDocument.partyName || ''}` : !current ? error ? 'Receipts could not be loaded' : 'Loading received vouchers...' : 'No received voucher recorded for this selection'}</small></article>
      <article><span>History last refreshed</span><strong>{fetchTime(current?.checkedAt)}</strong><small>{loading ? 'Refreshing…' : 'Sync checks and actual data receipts are tracked separately'}</small></article>
    </div>
    {current?.commands?.length > 0 && <section className="dispatch-card"><div className="dispatch-card-head"><h2>Recent sync requests</h2></div><div className="dispatch-pipeline-table"><table><thead><tr><th>Requested at</th><th>Bridge</th><th>Mode</th><th>Request status</th></tr></thead><tbody>{current.commands.map(command => <tr key={command.id}><td>{fetchTime(command.requestedAt)}</td><td>{command.bridgeId}</td><td>{command.mode}</td><td>{command.status}{command.error && <small>{command.error}</small>}</td></tr>)}</tbody></table></div></section>}
    <section className="dispatch-card">
      <div className="dispatch-card-head"><div><p>RECEIPT LOG</p><h2>{view === 'batches' ? 'Fetch batches' : 'Received vouchers & items'}</h2></div><span>{current?.total ?? '…'} {view === 'batches' ? 'batches' : 'item receipts'}</span></div>
      <div className="dispatch-fetch-controls">
        <select aria-label="Fetch history view" value={view} onChange={event => { change(setView, event.target.value); setSyncId(''); }}><option value="batches">Fetch batches</option><option value="items">Received vouchers & items</option></select>
        <input aria-label="Search fetch history" placeholder={view === 'items' ? 'Search invoice / client / item / job' : 'Search company / bridge / batch ID'} maxLength={150} value={search} onChange={event => change(setSearch, event.target.value)} />
        {syncId && <button type="button" onClick={() => { setSyncId(''); setPage(1); }}>Show all received items</button>}
      </div>
      {syncId && <p className="dispatch-register-help">Showing immutable item receipts for batch {syncId}. A later sync does not replace this history.</p>}
      <div className="dispatch-pipeline-table"><table>
        <thead><tr>{(view === 'batches' ? ['Received at', 'Computer / company', 'Result', 'Vouchers / items', 'Mode', 'Details'] : ['Received at', 'Voucher / client', 'Item / quantity', 'Job / challan', 'State at receipt', 'Action']).map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{(current?.rows || []).map(row => view === 'batches' ? <tr key={row.id}>
          <td>{fetchTime(row.completedAt || row.startedAt)}<small>Started: {fetchTime(row.startedAt)}</small></td><td>{row.bridgeId}<small>{row.company}</small></td><td><b>{fetchRunLabel(row)}</b><small>{row.status === 'RECORDED' ? 'Source storage complete; ERP evaluation may still be pending' : row.status}</small>{row.error && <small className="dispatch-inline-error">{row.error}</small>}</td><td>{row.documentsRecorded ?? 0} vouchers · {row.linesRecorded ?? 0} items<small>{row.alreadyKnownDocuments || 0} already known · {row.staleDocuments || 0} older versions skipped</small></td><td>{row.syncMode}{row.reportOnly && <small>Report only</small>}</td><td><button type="button" onClick={() => showItems(row.syncId)}>View received items</button></td>
        </tr> : <tr key={row.id}><td>{fetchTime(row.timestamp)}<small>{row.bridgeId}</small></td><td>{row.docType} {row.docNo}<small>{row.client} · Voucher date: {row.date}</small></td><td>{row.extractedFields?.itemName || row.lineItemRef}<small>{row.extractedFields?.quantityText || [row.extractedFields?.quantity, row.extractedFields?.unit].filter(value => value != null && value !== '').join(' ') || 'Quantity not recorded'}</small></td><td>Job {row.extractedFields?.jobReference || '—'}<small>Challan {row.extractedFields?.challanNo || row.extractedFields?.voucherChallanNo || '—'}</small></td><td>{String(row.outcome || '').replaceAll('_', ' ')}<small>Historical receipt state, not current ERP status</small></td><td>{row.lineId && <button type="button" onClick={() => onReview(String(row.lineId))}>Open entry</button>}</td></tr>)}</tbody>
      </table></div>
      {!current?.rows?.length && <p className="dispatch-register-help">{loading || !current && !error ? 'Loading history…' : error && !current ? 'History could not be loaded. Use Refresh history to retry.' : view === 'items' ? 'No item receipt records match. Empty syncs and checks of already known vouchers may have no item receipts; see the batch counts above.' : 'No fetch batches match. A connected bridge must send a sync before data appears here.'}</p>}
      <div className="dispatch-register-pagination"><span>Page {page} of {current?.pages || 1}</span><button type="button" disabled={!current || page <= 1 || loading} onClick={() => setPage(value => value - 1)}>Previous page</button><button type="button" disabled={!current || page >= current.pages || loading} onClick={() => setPage(value => value + 1)}>Next page</button></div>
    </section>
  </div>;
}
