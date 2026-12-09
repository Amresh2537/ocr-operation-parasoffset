"use client";

import { useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchEntryEditor({ row, onComplete }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState({ jobCardNo: row.overrides?.values?.jobCardNo || row.jobReference || '', serialReference: row.overrides?.values?.serialReference || row.serialReference || '' });
  const [preview, setPreview] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(row.entryEdit?.status === 'VERIFICATION_REQUIRED');
  const [version, setVersion] = useState(Number(row.version || 0));
  const [message, setMessage] = useState('');
  async function action(action) {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await requestJson(`/api/dispatch/lines/${row.id}/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, version,
        ...(action !== 'verify' ? { values } : {}), ...(action === 'save' ? { token: preview.token, approved: true, note } : {}) }) });
      if (action === 'preview') setPreview(result);
      else if (result.status === 'VERIFIED') { setMessage('Entry updated.'); setPreview(null); setPending(false); await onComplete(); }
      else { setPending(result.status === 'VERIFICATION_REQUIRED'); setError(result.reason || 'Verify the previous edit before continuing.'); }
    } catch (error) { setError(error.message); setPreview(null); }
    finally {
      if (action !== 'preview') {
        try { const latest = await requestJson(`/api/dispatch/lines/${row.id}`); setVersion(Number(latest.version || 0)); setPending(latest.entryEdit?.status === 'VERIFICATION_REQUIRED'); } catch { /* Keep the saved draft for retry. */ }
      }
      setBusy(false);
    }
  }
  if (!open && !pending) return <>
    <div className="dispatch-review-action-copy"><span>{row.voucherNumber}</span><strong>Edit this ERP entry</strong><p>Correct the job card and S.No references.</p>{message && <p role="status">{message}</p>}</div>
    <div className="dispatch-review-action-buttons"><button type="button" className="dispatch-review-save" onClick={() => setOpen(true)}>Edit entry</button></div>
  </>;
  return <section className="dispatch-fix-form dispatch-entry-editor" aria-label="Edit existing entry">
    <h3>Edit entry</h3><p>Correct the job card and S.No references for this entry.</p>
    <fieldset disabled={busy || pending}>
      {Object.entries({ jobCardNo: 'Job card number', serialReference: 'Serial / S.No' }).map(([field, label]) => <label key={field}>{label}<input inputMode="numeric" value={values[field]} maxLength={10} onChange={event => { setValues(current => ({ ...current, [field]: event.target.value })); setPreview(null); }} /></label>)}
      <label>Review note<textarea value={note} maxLength={1000} onChange={event => setNote(event.target.value)} /></label>
    </fieldset>
    {preview && <div role="status"><p>Job card: {preview.before.jobCardNo || 'Missing'} → {preview.values.jobCardNo}<br />S.No: {preview.before.serialReference || 'Missing'} → {preview.values.serialReference}</p><p>{preview.correction ? `ERP transaction #${preview.transactionId} will move from Job ${preview.correction.baseline.jobCardNo} to Job ${preview.values.jobCardNo}.` : 'References verified against the existing ERP entry.'}</p></div>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <div className="dispatch-actions">{pending ? <button type="button" disabled={busy} onClick={() => action('verify')}>Verify previous edit</button> : <>
      <button type="button" disabled={busy || !values.jobCardNo || !values.serialReference} onClick={() => action('preview')}>Check changes</button>
      {preview && <button type="button" disabled={busy || !note.trim()} onClick={() => action('save')}>Approve &amp; save changes</button>}
      <button type="button" disabled={busy} onClick={() => { setOpen(false); setPreview(null); setError(''); }}>Cancel</button>
    </>}</div>{busy && <p role="status">Checking entry…</p>}
  </section>;
}
