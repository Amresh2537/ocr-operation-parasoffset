'use client';

import { useState } from 'react';

export default function SavedRemarkEditor({ entry, onSave, onRefresh, disabled = false }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [savedRemark, setSavedRemark] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const remark = savedRemark ?? entry.localReviewRemark ?? '';
  const valid = draft.trim().length >= 8 && draft.trim().length <= 1000;

  async function save(event) {
    event.preventDefault();
    if (!valid || saving || disabled) return;
    setSaving(true); setError(''); setMessage('');
    try {
      await onSave(entry.id || String(entry._id), draft.trim());
      setSavedRemark(draft.trim());
      setEditing(false);
      setMessage('Remark saved.');
      try { await onRefresh?.(); }
      catch { setMessage('Remark saved. Refresh the report to reload its history.'); }
    } catch (failure) {
      setError(failure.message || 'Remark could not be saved. Please retry.');
    } finally { setSaving(false); }
  }

  return <div className="saved-remark-editor">
    <p><strong>Remark:</strong> {remark || 'No remark added.'}</p>
    {editing ? <form onSubmit={save}>
      <label htmlFor={`saved-remark-${entry.id || entry._id}`}>Edit saved remark</label>
      <textarea id={`saved-remark-${entry.id || entry._id}`} className="input textarea" value={draft} minLength={8} maxLength={1000} required disabled={saving || disabled} onChange={event => setDraft(event.target.value)} />
      <p className="help">8–1000 characters. Updates the remark in this app; the ERP completion stays unchanged.</p>
      <div className="toolbar">
        <button type="submit" className="btn compact-btn" disabled={!valid || saving || disabled}>{saving ? 'Saving…' : 'Save remark'}</button>
        <button type="button" className="btn secondary compact-btn" disabled={saving} onClick={() => { setEditing(false); setError(''); }}>Cancel</button>
      </div>
    </form> : <button type="button" className="row-secondary-action" disabled={saving || disabled} onClick={() => { setDraft(remark); setError(''); setMessage(''); setEditing(true); }}>Edit remark</button>}
    {error ? <p role="alert">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
  </div>;
}
