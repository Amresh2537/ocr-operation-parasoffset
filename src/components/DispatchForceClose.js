"use client";

import { useState } from 'react';
import { canForceCloseDispatchRow } from '@/lib/dispatch-force-close.mjs';

export default function DispatchForceClose({ row, busy, onClose }) {
  const [comment, setComment] = useState('');
  if (row.processingState === 'FORCE_CLOSED') return <section className="dispatch-force-close dispatch-closure-remarks" aria-label="Closure remarks">
    <h3>Force closed with remarks</h3><p className="dispatch-closure-comment">{row.forceClosure?.comment || 'See entry log for remarks.'}</p>
    <p>{row.forceClosure?.by?.displayName || row.forceClosure?.by?.userId || 'Reviewer'}{row.forceClosure?.at ? ` · ${new Date(row.forceClosure.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST` : ''}</p>
    <small>Closed by reviewer. This action did not create a new ERP entry.</small>
  </section>;
  if (!canForceCloseDispatchRow(row)) return null;
  return <details className="dispatch-force-close">
    <summary>Force close with comment</summary>
    <p>Already submitted against another challan or entry? Add the reference and reason below. Submit to remove this item from Pending and show it in Posted with these remarks. This does not create an ERP entry.</p>
    <label>Closure comment (required)<textarea rows={3} maxLength={1000} required disabled={busy} value={comment} onChange={event => setComment(event.target.value)} placeholder="Example: Submitted against challan 123 / JC 456. Closing this pending entry." /></label>
    <div className="dispatch-actions"><button type="button" disabled={busy || !comment.trim()} onClick={() => onClose(comment.trim())}>{busy ? 'Please wait…' : 'Submit comment & close'}</button></div>
  </details>;
}
