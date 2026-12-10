"use client";

import { useEffect, useState } from 'react';
import DispatchLoading from '@/components/DispatchLoading';
import { requestJson } from '@/lib/client-request.mjs';
import { dispatchItemTitle, dispatchJobs } from '@/lib/dispatch-entry-list.mjs';

const time = value => value && Number.isFinite(new Date(value).getTime())
  ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Not recorded';

export default function DispatchAutomaticPosted({ revision = 0 }) {
  const [search, setSearch] = useState('');
  const [client, setClient] = useState('');
  const [job, setJob] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const query = new URLSearchParams({ posting: 'automatic', state: 'COMPLETED', showSuccessful: '1', search, client, job, from, to, page: String(page) }).toString();
  const current = data?.query === query ? data : null;
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      setLoading(true); setError('');
      try {
        const body = await requestJson(`/api/dispatch/entries?${query}`);
        if (!active) return;
        if (body.page !== page) { setPage(body.page); return; }
        setData({ ...body, query });
      } catch (error) { if (active) setError(error.message || 'Could not load automatically posted entries.'); }
      finally { if (active) setLoading(false); }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query, page, revision, refresh]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) setRefresh(value => value + 1);
    }, 60000);
    return () => clearInterval(timer);
  }, []);
  function change(setter, value) { setter(value); setPage(1); }
  function clear() { setSearch(''); setClient(''); setJob(''); setFrom(''); setTo(''); setPage(1); }
  return <section className="dispatch-card dispatch-automatic-posted" aria-label="Automatically posted entries">
    <div className="dispatch-card-head"><div><p>VERIFIED QUEUE POSTINGS</p><h2>Automatically posted</h2></div><button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh list</button></div>
    <p className="dispatch-register-help">Verified ERP postings by the queue or AI, with no recorded manual correction or approval. Historical queue entries use their original successful posting history; their run trigger may not have been retained. Known manually started runs are excluded. Refreshes every minute.</p>
    <div className="dispatch-automatic-filters">
      <label>Invoice, DN or item<input aria-label="Search automatic postings" maxLength={150} value={search} onChange={event => change(setSearch, event.target.value)} placeholder="Invoice / DN / item" /></label>
      <label>Client<input aria-label="Automatic posting client" maxLength={150} value={client} onChange={event => change(setClient, event.target.value)} /></label>
      <label>Job card<input aria-label="Automatic posting job" maxLength={150} value={job} onChange={event => change(setJob, event.target.value)} /></label>
      <label>Document date from<input aria-label="Automatic posting from date" type="date" value={from} onChange={event => change(setFrom, event.target.value)} /></label>
      <label>Document date to<input aria-label="Automatic posting to date" type="date" value={to} onChange={event => change(setTo, event.target.value)} /></label>
      <button type="button" onClick={clear}>Clear filters</button>
    </div>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
    {loading && <DispatchLoading label="Loading automatically posted entries..." compact />}
    {!error && current && <>
      <p role="status" className="dispatch-register-help"><strong>{current.total.toLocaleString('en-IN')}</strong> automatically posted entries · latest verified first</p>
      <div className="dispatch-automatic-table"><table><caption>Entries posted automatically and verified in ERP</caption><thead><tr><th>Document / date</th><th>Client / item</th><th>JC / S.No.</th><th>Quantity</th><th>Posted by</th><th>Verified at (IST)</th><th>ERP transaction ID</th></tr></thead><tbody>
        {current.rows.map(row => <tr key={row.id}>
          <td><strong>{row.voucherNumber}</strong><small>{row.voucherTypeName} · {row.voucherDate}</small>{row.challanNo && <small>Challan {row.challanNo}</small>}</td>
          <td><strong>{row.partyName}</strong><small>{dispatchItemTitle(row)}</small></td>
          <td>{dispatchJobs(row).join(', ') || 'Not recorded'}<small>S.No. {row.overrides?.values?.serialReference || row.serialReference || 'Not recorded'}</small></td>
          <td>{row.quantityText || `${row.quantity ?? ''} ${row.unit || ''}`.trim()}</td>
          <td><span className="dispatch-status success">{row.postingProvenance?.actorType === 'automatic-ai-review' ? 'Automatic · AI' : 'Automatic queue'}</span>{!row.postingProvenance?.initiatedByType && (!row.postingProvenance || row.postingProvenance.actorType === 'received-push') && <small>Historical queue posting</small>}</td>
          <td>{time(row.verifiedAt)}</td>
          <td>{[...new Set([...(row.erpTransactions || []).map(tx => tx.id), row.erpTransactionId].filter(id => id != null))].join(', ')}</td>
        </tr>)}
        {!current.rows.length && <tr><td colSpan={7}>No verified automatic postings match these filters. Manual and unclassified entries remain in Entries.</td></tr>}
      </tbody></table></div>
      <nav className="dispatch-queue-pagination" aria-label="Automatic posting pages"><span>Page {current.page} of {current.pages}</span><div className="dispatch-queue-page-controls"><button type="button" disabled={loading || current.page <= 1} onClick={() => setPage(value => value - 1)}>Previous page</button><button type="button" disabled={loading || current.page >= current.pages} onClick={() => setPage(value => value + 1)}>Next page</button></div></nav>
    </>}
  </section>;
}
