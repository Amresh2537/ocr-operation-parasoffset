"use client";

import { useEffect, useRef } from 'react';
import { dispatchUserMessages, dispatchSaveIssueTitle } from '@/lib/dispatch-user-message.mjs';

export default function DispatchSaveOutcomeDialog({ result, busy, onFix, onClose, buyerConfirmation, onConfirmSameCustomer }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    if (result) {
      if (!element?.open) element?.showModal();
      element?.scrollTo({ top: 0 });
    } else element?.close();
  }, [result]);
  const title = dispatchSaveIssueTitle(result?.issues, result?.canEdit ? 'Could not save in ERP' : 'ERP verification required');
  const alreadySaved = title.startsWith('Already in ERP') || title.startsWith('Dispatch already saved');
  return <dialog ref={dialog} className="dispatch-save-dialog" aria-labelledby="dispatch-save-outcome-title" aria-describedby="dispatch-save-outcome-reasons" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><div><p className="dispatch-save-eyebrow">ERP SAVE RESULT</p><h2 id="dispatch-save-outcome-title">{title}</h2></div><button type="button" className="dispatch-save-close" aria-label="Close save result" disabled={busy} onClick={onClose}>×</button></header>
    <p><strong>{result?.voucher}</strong></p>
    <section id="dispatch-save-outcome-reasons" className="dispatch-save-issues" aria-live="assertive"><h3>{result?.canEdit ? 'Why it could not be saved' : 'Check the previous save result'}</h3><ul>{dispatchUserMessages(result?.issues).map((issue, index) => <li key={index}>{issue}</li>)}</ul></section>
    <p>{alreadySaved ? 'Check the existing ERP entry. Do not create another dispatch.' : result?.canEdit ? 'Open the entry details to correct the missing or conflicting information.' : 'Verify the existing ERP result before trying to save again.'}</p>
    {result?.canEdit && buyerConfirmation && <p>Use ERP customer: <strong>{buyerConfirmation.partyName}</strong>. Original Tally name will be retained.</p>}
    <footer>{result?.canEdit && buyerConfirmation && <button type="button" disabled={busy} onClick={onConfirmSameCustomer}>Yes, same customer - save it</button>}<button type="button" disabled={busy} onClick={onClose}>Close</button><button type="button" disabled={busy} onClick={onFix}>{alreadySaved ? 'View details' : result?.canEdit ? 'Correct here' : 'View details'}</button></footer>
  </dialog>;
}
