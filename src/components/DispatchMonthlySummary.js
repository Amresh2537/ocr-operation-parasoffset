'use client';

import { useEffect, useMemo, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';
import { previousSummaryMonth, summaryMonthRange, summaryMonthChoices, monthlyCustomerMessage, monthlyCustomerText, monthlySummaryCsv } from '@/lib/dispatch-monthly-summary.mjs';

const customerEmailLabel = client => client.customerEmail || (client.emailStatus === 'unavailable'
  ? 'ERP email lookup unavailable — refresh to retry' : client.emailStatus === 'not_found' ? 'Customer not found in ERP' : 'No email in ERP');

export default function DispatchMonthlySummary({ revision: externalRevision = 0 }) {
  const [filters, setFilters] = useState(() => { const month = previousSummaryMonth(); return { month, ...summaryMonthRange(month) }; });
  const [report, setReport] = useState(null), [customer, setCustomer] = useState('');
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const months = useMemo(() => summaryMonthChoices(), []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(async () => {
      setBusy(true); setError(''); setNotice('');
      try {
        const query = new URLSearchParams({ from: filters.from, to: filters.to });
        const result = await requestJson(`/api/dispatch/monthly-summary?${query}`, { timeoutMs: 75000, signal: controller.signal });
        if (active) { setReport(result); setCustomer(result.clients.length === 1 ? result.clients[0].id : ''); }
      } catch (error) { if (active) { setReport(null); setError(error.message); } }
      finally { if (active) setBusy(false); }
    }, 300);
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [filters.from, filters.to, revision, externalRevision]);
  const change = next => { setReport(null); setCustomer(''); setNotice(''); setError(''); setFilters(next); };
  const client = report?.clients.find(item => item.id === customer);
  const canShare = Boolean(client && !client.missingCustomer);
  const download = clients => {
    if (!clients.length || !report) return;
    const url = URL.createObjectURL(new Blob([monthlySummaryCsv(clients)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    const name = clients.length === 1 ? clients[0].customer.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) : 'all-customers';
    link.href = url; link.download = `monthly-summary-${name}-${report.from}-to-${report.to}.csv`;
    document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(monthlyCustomerText(client, report)); setNotice('Customer summary and reconciliation message copied.'); }
    catch { setNotice('Copy was unavailable. You can select the report text or download the CSV.'); }
  };
  return <section className="dispatch-monthly-summary" aria-label="Monthly customer summaries">
    <div className="dispatch-card monthly-controls">
      <div className="dispatch-card-head"><div><h2>Monthly customer summary</h2><p>Review last month’s invoices and delivery challans, customer by customer.</p></div></div>
      <form onSubmit={event => { event.preventDefault(); setRevision(value => value + 1); }}>
        <label>Month<select value={filters.month} onChange={event => { const month = event.target.value; if (month) change({ month, ...summaryMonthRange(month) }); }}>
          <option value="" disabled>Custom date range</option>{months.map(month => <option key={month.value} value={month.value}>{month.label}</option>)}
        </select></label>
        <label>From date<input type="date" required value={filters.from} max={filters.to || undefined} onChange={event => change({ ...filters, month: '', from: event.target.value })} /></label>
        <label>To date<input type="date" required value={filters.to} min={filters.from || undefined} onChange={event => change({ ...filters, month: '', to: event.target.value })} /></label>
        <button type="submit" disabled={busy}>{busy ? 'Generating…' : 'Refresh summary'}</button>
      </form>
      <p className="monthly-help">The month sets its first and last dates automatically. Includes invoices and delivery notes whether or not a job card or serial number is present.</p>
    </div>
    {busy && <p role="status" className="monthly-status">Fetching invoices and delivery notes for the selected period…</p>}
    {error && <p role="alert" className="dispatch-error">{error}</p>}
    {report && !busy && <>
      <div className="monthly-metrics" aria-label="Report totals">
        <div><strong>{report.customerCount}</strong><span>Customer summaries</span></div><div><strong>{report.documentCount}</strong><span>Documents</span></div>
        <div><strong>{report.invoiceCount}</strong><span>Invoices</span></div><div><strong>{report.deliveryCount}</strong><span>Delivery notes</span></div>
      </div>
      {!report.clients.length ? <div className="dispatch-card monthly-status">No invoices or delivery notes were found for this period.</div> : <>
        <div className="monthly-customer-controls">
          <label>Customer<select value={customer} onChange={event => { setCustomer(event.target.value); setNotice(''); }}><option value="">All customers — overview</option>
            {report.clients.map(client => <option key={client.id} value={client.id}>{client.customer}{client.company ? ` — ${client.company}` : ''} ({client.documents.length})</option>)}
          </select></label>
          <button type="button" onClick={() => download(report.clients)}>Download all customers CSV</button>
        </div>
        {!client && <div className="monthly-customer-grid">{report.clients.map(client => <button type="button" key={client.id} onClick={() => { setCustomer(client.id); setNotice(''); }}>
          <strong>{client.customer}</strong><small>{client.company}</small><span className="monthly-email">{customerEmailLabel(client)}</span><span>{client.invoiceCount} invoices · {client.deliveryCount} delivery notes</span><b>View customer summary →</b>
        </button>)}</div>}
        {client && <>
          <div className="monthly-share-actions"><button type="button" disabled={!canShare} onClick={copy}>Copy customer summary</button>
            <button type="button" disabled={!canShare} onClick={() => download([client])}>Download customer CSV</button>
            <button type="button" disabled={!canShare} onClick={() => window.print()}>Print / Save PDF</button></div>
          {client.missingCustomer && <p role="alert" className="dispatch-error">Assign the missing customer name before sharing this report.</p>}
          {notice && <p role="status" className="monthly-status">{notice}</p>}
          <article className="dispatch-card monthly-print-surface">
            <header><p>{client.company || 'Paras Offset'}</p><h2>Monthly invoice &amp; delivery summary</h2><h3>{client.customer}</h3><p>{report.from} to {report.to} · {client.invoiceCount} invoices · {client.deliveryCount} delivery notes</p></header>
            <p className="monthly-customer-message">{monthlyCustomerMessage(client, report)}</p>
            <div className="monthly-table-wrap"><table><thead><tr><th scope="col">S.No.</th><th scope="col">Document date</th><th scope="col">Document number</th><th scope="col">Document description</th><th scope="col">Document type</th><th scope="col">Customer email</th></tr></thead>
              <tbody>{client.documents.map((document, index) => <tr key={document.id}><td>{index + 1}</td><td>{document.date}</td><td>{document.number}</td><td className="monthly-description">{document.description}</td><td>{document.type}</td><td className="monthly-email">{customerEmailLabel(client)}</td></tr>)}</tbody>
            </table></div>
          </article>
        </>}
      </>}
      <p className="monthly-help">Generated {new Date(report.generatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. Sync the selected month’s data before sending. A document appears once; item descriptions are combined and cost components do not create extra rows. Invoices and their delivery notes remain separate documents. Nothing is sent automatically.</p>
    </>}
  </section>;
}
