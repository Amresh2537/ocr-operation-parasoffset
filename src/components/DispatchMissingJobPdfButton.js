"use client";

import { useRef, useState } from 'react';

export default function DispatchMissingJobPdfButton({ query, disabled = false }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = useRef(false);
  const download = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const response = await fetch('/api/dispatch/missing-job-summary', { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(100000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filters: query }) });
      if (!response.ok) {
        let message = 'PDF summary could not be downloaded. Please retry.';
        try { message = (await response.json()).error || message; } catch { /* Retain a readable message for gateway HTML. */ }
        throw Error(message);
      }
      if (!response.headers.get('Content-Type')?.includes('application/pdf')) throw Error('The server did not return a PDF summary. Sign in again if your session expired.');
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
      link.href = url; link.download = `missing-jc-summary-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setError(error.name === 'TimeoutError' ? 'PDF summary took too long. Try a smaller client/date selection.' : error.message); }
    finally { pending.current = false; setBusy(false); }
  };
  return <div className="dispatch-missing-pdf-download">
    <button type="button" disabled={disabled || busy} onClick={download}>{busy ? 'Preparing PDF…' : 'Download PDF summary'}</button>
    <span>All matching pages · current client, date and status filters</span>
    {error && <p role="alert" className="dispatch-inline-error">{error}</p>}
  </div>;
}
