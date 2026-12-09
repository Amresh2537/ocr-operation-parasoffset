"use client";

import { useEffect, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchAmendment({ row, writesEnabled, onComplete }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pendingVerification, setPendingVerification] = useState(false);
  const [resolved, setResolved] = useState(false);
  useEffect(() => {
    let active = true;
    requestJson(`/api/dispatch/lines/${row.id}/amendment`).then(body => {
      if (active) { setPreview(body); setApproved(false); }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [row.id, row.version, revision]);
  const verify = pendingVerification || preview?.verificationRequired || row.amendment?.status === 'VERIFICATION_REQUIRED';
  async function submit(action) {
    setBusy(true); setError('');
    try {
      const result = await requestJson(`/api/dispatch/lines/${row.id}/amendment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        action, version: Number(preview?.version ?? row.version ?? 0), ...(action === 'approve' ? { token: preview.token, approved } : {}), ...(['approve', 'reject'].includes(action) ? { note } : {}),
      }) });
      setPendingVerification(result.amendmentStatus === 'VERIFICATION_REQUIRED');
      setResolved(['POSTED', 'ALREADY_RECORDED', 'REJECTED'].includes(result.state));
      await onComplete();
      setRevision(value => value + 1);
    } catch (error) { setError(error.message); setApproved(false); setPreview(null); setRevision(value => value + 1); }
    finally { setBusy(false); }
  }
  return <section className="dispatch-line-detail" aria-label="Review changed voucher">
    <h3>Approval required — existing voucher changed</h3>
    <p>Review the changes below. Approval updates the existing ERP entry; it does not create a second entry.</p>
    {!verify && <div className="dispatch-actions"><button disabled={busy || resolved} onClick={() => submit('recheck')}>Recheck existing ERP entry</button><p>Already correct in ERP? Verify the current details to clear this hold without sending another entry.</p></div>}
    {error && <p role="alert" className="dispatch-error">{error}</p>}
    {!preview ? error ? <><p>The comparison could not be loaded. Reload it before reviewing this change.</p><button disabled={busy} onClick={() => { setError(''); setRevision(value => value + 1); }}>Reload comparison</button></> : <p>Loading previous and revised values…</p> : <>
      <p>ERP transaction: {preview.transactionId || 'Unresolved'} · Challan: {preview.challanNo || 'Unresolved'}</p>
      <div className="dispatch-pipeline-table"><table><thead><tr><th>Field</th><th>Previous ERP value</th><th>Revised value</th></tr></thead><tbody>
        {preview.changes.map(change => <tr key={change.field}><td>{change.label}</td><td>{String(change.before ?? '') || '—'}</td><td>{String(change.after ?? '') || '—'}</td></tr>)}
      </tbody></table></div>
      {preview.reasons.map(reason => <p key={reason}>{reason}</p>)}
      {verify ? <><p role="status">The previous update needs verification. No update will be resent.</p><button disabled={busy || resolved} onClick={() => submit('verify')}>Verify previous update</button></> : <>
        <label>Review note<textarea value={note} maxLength={1000} onChange={event => setNote(event.target.value)} disabled={busy || resolved} /></label>
        <label><input type="checkbox" checked={approved} disabled={busy || resolved || !preview.canApprove} onChange={event => setApproved(event.target.checked)} /> I approve the revised values shown above.</label>
        {!writesEnabled && <p>ERP updates are disabled for this voucher or server.</p>}
        <div className="dispatch-actions"><button disabled={busy || resolved || !approved || !note.trim() || !preview.canApprove || !writesEnabled} onClick={() => submit('approve')}>Approve &amp; update existing entry</button>
          <button disabled={busy || resolved || !note.trim()} onClick={() => submit('reject')}>Reject change — keep existing ERP entry</button></div>
      </>}
    </>}
    {busy && <p role="status">Saving review and verifying ERP…</p>}
    {resolved && <p role="status">Review saved. Refresh Entries to see the latest status.</p>}
  </section>;
}
