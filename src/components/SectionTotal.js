"use client";

import { useState } from 'react';
import { sectionTotalOptions, sectionTotalBlock, sectionQuantityValid } from '@/lib/section-total.mjs';
import { groupReviewSnapshot } from '@/lib/group-review.mjs';

export default function SectionTotal({ rows, disabled, onCombine, onReview }) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState({});
  const options = sectionTotalOptions(rows);
  if (!options.length || !onCombine) return null;
  const choice = options.find(option => option.key === selected) || options[0];
  const invalid = choice.rows.filter(row => !sectionQuantityValid(row));
  const included = choice.rows.filter(row => sectionQuantityValid(row) || !excluded[row.id]);
  const block = sectionTotalBlock(included);
  const incomplete = included.some(row => !sectionQuantityValid(row));
  const quantity = included.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0);
  async function combine() {
    setBusy(true); setError('');
    try { await onCombine({ rows: choice.rows.map(row => ({ id: row.id, snapshot: row.reviewSnapshot || groupReviewSnapshot(row) })),
      excludedRows: invalid.filter(row => excluded[row.id]).map(row => ({ id: row.id, confirmed: true })) }); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  return <section className="section-total-panel" aria-label="Job ki rows jodkar ek ERP entry">
    <h3>Saari rows jodkar ek ERP entry</h3>
    <p>PDF section ya job group select karein. Reviewed aur unreviewed unsaved rows ek saath judengi. Pehle se saved rows dobara nahi judengi.</p>
    <label>PDF section / job group<select className="input" value={choice.key} disabled={disabled || busy} onChange={event => { setSelected(event.target.value); setExcluded({}); setError(''); }}>
      {options.map(option => <option key={option.key} value={option.key}>Page {option.page} · {option.label} · {option.rows.length} unsaved rows · {option.incomplete ? 'Quantity incomplete' : `Total ${option.quantity}`}</option>)}
    </select></label>
    {invalid.map(row => <div key={row.id}>
      <p><strong>{row.sourceRow}: quantity missing/invalid.</strong>{onReview ? <button type="button" className="btn secondary compact-btn" disabled={disabled || busy} onClick={() => onReview(row)}>Review row</button> : null}</p>
      <label><input type="checkbox" checked={Boolean(excluded[row.id])} disabled={disabled || busy} onChange={event => setExcluded(value => ({ ...value, [row.id]: event.target.checked }))} /> Maine PDF check kiya: yeh cancelled/non-production row hai. Is row ko total se exclude karein.</label>
    </div>)}
    <p>{included.map(row => row.quantity ?? '?').join(' + ')}{incomplete ? ' — total abhi incomplete hai' : <> = <strong>{quantity}</strong></>}. {included.length} rows ki mapping ek baar confirm karein, phir ERP mein ek total entry save hogi.</p>
    <button type="button" className="btn compact-btn" disabled={disabled || busy || Boolean(block)} onClick={combine}>{busy ? 'Creating total…' : choice.alphabet ? `Combine ${choice.alphabet} into one entry` : 'Combine group into one entry'}</button>
    {block ? <p role="status">{block}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
