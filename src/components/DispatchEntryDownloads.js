"use client";

import { useRef, useState } from 'react';
import { dispatchFinancialYears, dispatchExportFilename } from '@/lib/dispatch-financial-year.mjs';

export default function DispatchEntryDownloads({ query, disabled = false, financialYear = '2026-27', onFinancialYearChange }) {
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  const pending = useRef(false);
  const download = async format => {
    if (pending.current) return;
    pending.current = true; setBusy(format); setError('');
    try {
      const response = await fetch('/api/dispatch/export', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(100000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filters: query, format }) });
      if (!response.ok) {
        let message = 'Download failed. Please retry.';
        try { message = (await response.json()).error || message; } catch { /* Preserve a readable error for gateway responses. */ }
        throw Error(message);
      }
      const type = format === 'pdf' ? 'application/pdf' : 'text/csv';
      if (!response.headers.get('Content-Type')?.includes(type)) throw Error('The export was not returned. Check your login and retry.');
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = dispatchExportFilename(new URLSearchParams(query), format);
      document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setError(error.name === 'TimeoutError' ? 'Export took too long. Select fewer clients or a shorter period.' : error.message); }
    finally { pending.current = false; setBusy(''); }
  };
  return <div className="dispatch-missing-pdf-download" aria-label="Download filtered entries">
    {onFinancialYearChange && <fieldset className="dispatch-export-year" disabled={disabled || Boolean(busy)}>
      <legend>Financial year</legend>
      {dispatchFinancialYears.map(year => <label key={year.value}>
        <input type="radio" name="dispatch-export-year" value={year.value} checked={financialYear === year.value} onChange={() => onFinancialYearChange(year.value)} />
        <span>{year.label}</span>
      </label>)}
    </fieldset>}
    <button type="button" disabled={disabled || Boolean(busy)} onClick={() => download('pdf')}>{busy === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}</button>
    <button type="button" disabled={disabled || Boolean(busy)} onClick={() => download('csv')}>{busy === 'csv' ? 'Preparing CSV…' : 'Download CSV'}</button>
    <span>FY {financialYear} · All matching pages · current filters · Includes job card and serial numbers; missing values are blank</span>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
  </div>;
}
