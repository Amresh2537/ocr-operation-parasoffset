"use client";

import { useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchEntryEditor({ row, onComplete }) {
  const original = { jobCardNo: String(row.jobReference ?? ''), serialReference: String(row.serialReference ?? '') };
  const saved = { jobCardNo: String(row.overrides?.values?.jobCardNo ?? original.jobCardNo), serialReference: String(row.overrides?.values?.serialReference ?? original.serialReference) };
  const differentReferences = Object.keys(original).some(field => original[field] !== saved[field]);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(saved);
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
    <div className="dispatch-review-action-copy"><span>{row.voucherNumber}</span><strong>Edit this ERP entry</strong><p>Saved references: Job {saved.jobCardNo || 'Missing'} / S.No {saved.serialReference || 'Missing'}.</p>{differentReferences && <p>These differ from the original Tally references shown above.</p>}{message && <p role="status">{message}</p>}</div>
    <div className="dispatch-review-action-buttons"><button type="button" className="dispatch-review-save" onClick={() => setOpen(true)}>Edit entry</button></div>
  </>;
  return <section className="dispatch-fix-form dispatch-entry-editor" aria-label="Edit existing entry">
    <h3>Edit entry · {row.voucherNumber}</h3>
    <p>The fields below start with this entry’s saved references. Opening this editor does not change or save them.</p>
    <div className="dispatch-source-table"><table aria-label="Original and saved references">
      <thead><tr><th>References</th><th>Job card number</th><th>Serial / S.No</th></tr></thead>
      <tbody>
        <tr><th scope="row">Original Tally</th><td>{original.jobCardNo || 'Missing'}</td><td>{original.serialReference || 'Missing'}</td></tr>
        <tr><th scope="row">Saved for this entry</th><td>{saved.jobCardNo || 'Missing'}</td><td>{saved.serialReference || 'Missing'}</td></tr>
      </tbody>
    </table></div>
    {differentReferences && <p role="status">Saved references differ from the original Tally document. Check the ERP job and item before approving a correction.</p>}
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
