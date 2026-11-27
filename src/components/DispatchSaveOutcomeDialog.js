"use client";

import { useEffect, useRef } from 'react';

export default function DispatchSaveOutcomeDialog({ result, busy, onFix, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    if (result) {
      if (!element?.open) element?.showModal();
      element?.scrollTo({ top: 0 });
    } else element?.close();
  }, [result]);
  return <dialog ref={dialog} className="dispatch-save-dialog" aria-labelledby="dispatch-save-outcome-title" aria-describedby="dispatch-save-outcome-reasons" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><div><p className="dispatch-save-eyebrow">ERP SAVE RESULT</p><h2 id="dispatch-save-outcome-title">{result?.canEdit ? 'Could not save in ERP' : 'ERP verification required'}</h2></div><button type="button" className="dispatch-save-close" aria-label="Close save result" disabled={busy} onClick={onClose}>×</button></header>
    <p><strong>{result?.voucher}</strong></p>
    <section id="dispatch-save-outcome-reasons" className="dispatch-save-issues" aria-live="assertive"><h3>{result?.canEdit ? 'Why it could not be saved' : 'Check the previous save result'}</h3><ul>{result?.issues?.map((issue, index) => <li key={index}>{issue}</li>)}</ul></section>
    <p>{result?.canEdit ? 'Open the entry details to correct the missing or conflicting information.' : 'Verify the existing ERP result before trying to save again.'}</p>
    <footer><button type="button" disabled={busy} onClick={onClose}>Close</button><button type="button" disabled={busy} onClick={onFix}>{result?.canEdit ? 'Correct here' : 'View details'}</button></footer>
  </dialog>;
}
