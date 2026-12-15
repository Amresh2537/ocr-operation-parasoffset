"use client";

import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';
import { dispatchUsageReferences } from '@/lib/dispatch-reference-usage.mjs';

export default function DispatchReferenceUsage({ challanNo = '', dnNo = '', linkedDnNos = '', inline = false }) {
  const params = new URLSearchParams({ challanNo, dnNo, linkedDnNos }).toString();
  const hasReferences = Boolean(`${challanNo}${dnNo}${linkedDnNos}`.trim());
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!hasReferences) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const body = await requestJson(`/api/dispatch/reference-usage?${params}`, { isActive: () => active });
        if (active) setResult({ params, revision, references: body.references });
      } catch (error) {
        if (active) setResult({ params, revision, error: error.message });
      }
    }, 500);
    // Ignore an obsolete lookup without aborting the browser's response body.
    // Native body cancellation can surface an AbortError during view cleanup.
    return () => { active = false; clearTimeout(timer); };
  }, [params, hasReferences, revision]);
  if (!hasReferences) return null;
  const current = result?.params === params && result?.revision === revision ? result : null;
  if (inline) return <span className="dispatch-reference-inline" aria-live="polite">
    {(current?.references || dispatchUsageReferences({ challanNo, dnNo, linkedDnNos })).map(reference => <span className="dispatch-reference-inline-row" key={`${reference.type}:${reference.value}`}>
      <span>{reference.value}</span>
      {reference.count > 0 ? <span className="dispatch-reference-badge" title={reference.entries.map(entry => `ERP #${entry.id}${entry.invoiceNo ? ` · Invoice ${entry.invoiceNo}` : ''}`).join('\n')}><span aria-hidden="true">✓ </span>Already used</span>
        : <span className="dispatch-reference-inline-status">{!current ? 'Checking…' : current.error ? 'Check unavailable' : 'Not found in ERP'}</span>}
    </span>)}
    {current?.error && <button type="button" className="dispatch-reference-inline-retry" title={current.error} onClick={() => setRevision(value => value + 1)}>Retry usage check</button>}
  </span>;
  return <section className="dispatch-reference-usage" aria-label="Challan and delivery note usage" aria-live="polite">
    <h3 className="dispatch-reference-title">Challan / D/N usage</h3>
    {!current ? <p className="dispatch-reference-note">Checking challan / D/N usage…</p> : current.error ? <p className="dispatch-reference-note">Usage check unavailable: {current.error} <button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button></p> : current.references.map(reference => <article className="dispatch-reference-card" key={`${reference.type}:${reference.value}`}>
      <header className="dispatch-reference-heading">
        <strong>{reference.type} {reference.value}</strong>
        {reference.count > 0 && <span className="dispatch-reference-badge">Already used</span>}
      </header>
      {reference.count > 0 ? <details className="dispatch-reference-details">
        <summary>View {reference.count} ERP {reference.count === 1 ? 'entry' : 'entries'}</summary>
        <div className="dispatch-reference-entries">{reference.entries.map(entry => <article className="dispatch-reference-entry" key={entry.id}>
          {entry.itemName && <strong className="dispatch-reference-item">{entry.itemName}</strong>}
          {entry.partyName && <p className="dispatch-reference-buyer">{entry.partyName}</p>}
          <dl className="dispatch-reference-facts">
            <div><dt>ERP entry</dt><dd>#{entry.id}</dd></div>
            {entry.invoiceNo && <div><dt>Invoice</dt><dd>{entry.invoiceNo}</dd></div>}
            {entry.jobCardNo && <div><dt>Job</dt><dd>{entry.jobCardNo}</dd></div>}
          </dl>
        </article>)}</div>
        {reference.count > reference.entries.length && <p className="dispatch-reference-note">Showing the first {reference.entries.length} of {reference.count} ERP entries.</p>}
      </details> : <p className="dispatch-reference-note">No existing ERP use found.</p>}
    </article>)}
    {current?.references?.some(reference => reference.count > 0) && <p className="dispatch-reference-note">Item, quantity and duplicate checks still apply before saving.</p>}
  </section>;
}
