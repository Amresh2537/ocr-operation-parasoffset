'use client';

import { useEffect, useRef, useState } from 'react';

export default function IgnoreConfirmation({ source, document = false, onClose, onConfirm }) {
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    cancelRef.current?.focus();
    return () => dialog.close();
  }, []);

  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError('');
    try { await onConfirm(); }
    catch (error) { setError(error.message || 'Could not ignore this item. Please try again.'); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <dialog ref={dialogRef} className="ignore-confirmation" aria-labelledby="ignore-confirmation-title" aria-describedby="ignore-confirmation-description" onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}>
    <div className="ignore-confirmation-heading">
      <span className="ignore-confirmation-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="12" r="8.5" /><path d="m6 6 12 12" /></svg></span>
      <button type="button" className="ignore-confirmation-close" aria-label="Close confirmation" disabled={busy} onClick={onClose}>×</button>
    </div>
    <h2 id="ignore-confirmation-title">Ignore {document ? 'this document' : 'this entry'}?</h2>
    <p id="ignore-confirmation-description">{document ? 'All remaining eligible entries in this document' : 'This entry'} will be marked as handled and removed from pending work.</p>
    <div className="ignore-confirmation-source"><small>{document ? 'Selected document' : 'Selected entry'}</small><strong>{document ? source.name : source.jobName || source.fileName || 'Production entry'}</strong>{!document ? <span>{[source.fileName && source.jobName ? source.fileName : '', source.page ? `Page ${source.page}` : '', source.sourceRow].filter(Boolean).join(' · ')}</span> : null}</div>
    <div className="ignore-confirmation-note"><strong>No ERP entry will be created.</strong><p>This item will stay ignored when the same document is uploaded again.{document ? ' Existing ERP saves will be preserved.' : ''}</p></div>
    {error ? <p className="ignore-confirmation-error" role="alert">{error}</p> : null}
    <div className="ignore-confirmation-actions"><button ref={cancelRef} type="button" className="btn secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={confirm}>{busy ? 'Ignoring…' : 'Yes, Ignore'}</button></div>
  </dialog>;
}
