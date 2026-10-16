'use client';

import { useEffect, useRef, useState } from 'react';
import { selectReviewCard } from '@/lib/erp-review-selection.mjs';
import { eligibleMachines } from '@/lib/production-policy.mjs';
import { resolutionInputValid, resolutionSnapshot, saveWarningIssue } from '@/lib/review-issues.mjs';

export default function IssuePopup({ row, issues, cards = [], operations = [], machines = [], onChange, onFindCards, onPageOperation, onVerify, onReject, onSubmit, onClose, mode = 'resolve', loading = false, sharedConfirmation = false }) {
  const [inputs, setInputs] = useState({});
  const [shared, setShared] = useState({});
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState('');
  const panel = useRef(null);
  const busy = running || loading;
  const snapshot = resolutionSnapshot(row);
  const updateShared = patch => setShared(current => ({
    ...current,
    ...(current.snapshot !== snapshot ? { confirmed: false } : {}),
    ...patch, snapshot,
  }));
  const update = (code, patch) => setInputs(current => ({ ...current, [code]: { ...current[code], ...patch, code, snapshot } }));
  const change = (key, value) => onChange?.({ [key]: value });
  const execute = async action => {
    setRunning(true); setFailure('');
    try { await action(); }
    catch { setFailure('The action could not be completed. Check your connection and retry. The row remains pending; use Verify ERP to check an uncertain write.'); }
    finally { setRunning(false); }
  };
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => previous?.focus?.();
  }, []);
  const values = issues.map(problem => ({ ...(sharedConfirmation ? { ...shared, remark: shared.remark || '', override: problem.code === 'qty_over_pending' && shared.confirmed === true } : inputs[problem.code] || {}), code: problem.code }));
  const ready = issues.every((problem, index) => (sharedConfirmation ? shared.snapshot : inputs[problem.code]?.snapshot) === snapshot && resolutionInputValid(problem, values[index], row));
  const select = (key, label, choices, valueKey, labelKey) => <label>{label}<select className="input" value={row[key] || ''} disabled={busy} onChange={event => change(key, event.target.value)}><option value="">Choose {label}</option>{choices.map(item => <option key={item[valueKey]} value={item[valueKey]}>{item[labelKey]} (#{item[valueKey]})</option>)}</select></label>;
  return <div className="issue-popup-backdrop"><section ref={panel} tabIndex={-1} className="issue-popup" role="dialog" aria-modal="true" aria-labelledby="issue-popup-title" onKeyDown={event => {
    if (event.key === 'Escape' && !running) onClose();
    if (event.key === 'Tab') {
      const controls = [...panel.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary')];
      if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === panel.current)) { event.preventDefault(); controls.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
    }
  }}>
    <div className="modal-head"><div><h2 id="issue-popup-title">{sharedConfirmation ? 'Save to ERP — confirm warnings' : mode === 'annotation' ? 'Update remark / Job No' : mode === 'page_operation' ? 'Set operation for whole page' : 'Review row issues'}</h2><p>{sharedConfirmation ? "Check the warnings and confirm once to save. A note is optional." : "Review each issue. Resolutions and remarks will be saved in the history."}</p></div><button className="close" disabled={busy} onClick={onClose} aria-label="Cancel">×</button></div>
    <div className="issue-popup-body"><dl className="issue-context">{[['File', row.fileName], ['Page', row.page], ['Job', row.jobName], ['Client', row.clientName], ['Selected JC', row.jobCardNumber], ['Operation', row.operationName || row.processType || row.selectedOperationId], ['Machine', row.actualMachineName || row.sourceMachineName || row.actualMachineId], ['Qty', row.quantity]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === 0 ? 0 : value || 'Missing'}</dd></div>)}</dl>
    {sharedConfirmation ? <div className="issue-shared-confirmation"><ul>{issues.filter(problem => !(issues.some(value => value.code === 'qty_over_pending') && problem.code.startsWith('erp_warning_') && /^Qty .*pending .*excess /i.test(problem.reason))).map(problem => <li key={problem.code}><strong>{problem.title}</strong><p>{problem.reason}</p></li>)}</ul><label>Confirmation note (optional)<textarea className="input textarea" maxLength={1000} value={shared.remark || ''} placeholder="Add a note if needed" onChange={event => updateShared({ remark: event.target.value })} /></label><label className="issue-checkbox"><input type="checkbox" checked={Boolean(shared.confirmed && shared.snapshot === snapshot)} onChange={event => updateShared({ confirmed: event.target.checked })} />{issues.some(problem => problem.code === 'qty_over_pending') ? 'I checked these warnings, approve the excess quantity shown above, and confirm this ERP entry' : 'I checked these warnings and confirm this ERP entry'}</label></div> : <ol className="issue-checklist">{issues.map(problem => {
      const input = inputs[problem.code] || {};
      const complete = input.snapshot === snapshot && resolutionInputValid(problem, input, row);
      return <li key={problem.code}><details open={!complete}><summary><span className="issue-state" aria-label={complete ? 'Resolved' : 'Pending'}>{complete ? '✓' : '○'}</span><span className="issue-title">{problem.title}</span><b className={`issue-severity ${problem.severity.toLowerCase()}`}>{problem.severity}</b></summary><p>{problem.reason}</p><small className="issue-code">{problem.code}</small>
        {problem.code === 'job_no_missing' ? <><label>Action<select className="input" value={input.action || ''} onChange={event => update(problem.code, { action: event.target.value, confirmed: false })}><option value="">Choose action</option><option value="enter_job_no">Enter Job No</option><option value="confirm_by_name">Confirm by name</option></select></label>{input.action === 'enter_job_no' ? <label>PDF Job No<input className="input" type="number" min="1" value={row.jobNumber || ''} onChange={event => change('jobNumber', event.target.value)} /></label> : null}{input.action === 'confirm_by_name' ? <p className="issue-caution">{problem.nameScore == null ? 'Name match score unverified. Check the selected JC and party yourself.' : Number(problem.nameScore) < 60 ? `Name match ${problem.nameScore}% — below 60%. Extra source verification required.` : `Name match ${problem.nameScore}%.`} By-name selection requires your confirmation.</p> : null}</> : null}
        {['job_no_missing','job_card_missing'].includes(problem.code) ? <><label>ERP Job Card<select className="input" value={row.jobCardSelectionConfirmed === false ? '' : row.jobCardKey || ''} onChange={event => { const card = cards.find(value => value.cardKey === event.target.value); onChange(selectReviewCard(row, card)); }}><option value="">Choose JC manually</option>{cards.map(card => <option key={card.cardKey} value={card.cardKey}>JC {card.jobCardNumber} · {card.clientName} · {card.jobName}</option>)}</select></label>{onFindCards ? <button className="btn secondary" disabled={busy} onClick={() => execute(onFindCards)}>Find ERP Job Cards</button> : null}</> : null}
        {problem.code === 'page_operation' ? select('processType', 'Page operation', operations, 'operationName', 'operationName') : null}
        {problem.code === 'operation_missing' ? <>{select('selectedOperationId', 'ERP operation', operations, 'operationId', 'operationName')}{onPageOperation ? <button className="btn secondary" disabled={busy} onClick={() => execute(onPageOperation)}>Set for whole page</button> : null}</> : null}
        {['machine_missing','lamination_machine'].includes(problem.code) ? <>{select('actualMachineId', 'ERP machine', eligibleMachines(machines, row), 'id', 'name')}<p>Alias suggestion: {row.learnedRuleSuggestions?.machineId || row.sourceMachineName || 'No verified alias'}. Confirm from the source.</p></> : null}
        {problem.code === 'qty_over_pending' ? <label className="issue-checkbox"><input type="checkbox" checked={Boolean(input.override)} onChange={event => update(problem.code, { override: event.target.checked })} /> Explicitly override excess quantity</label> : null}
        {problem.code === 'shift_defaulted' ? select('shift', 'Shift', [{ id: 'Day', name: 'Day' }, { id: 'Night', name: 'Night' }], 'id', 'name') : null}
        {problem.code.startsWith('date_') ? <label>Production date<input className="input" type="date" value={row.workDate || ''} onChange={event => change('workDate', event.target.value)} /></label> : null}
        {problem.code === 'quantity_invalid' ? <label>Completed quantity<input className="input" type="number" min="1" value={row.quantity || ''} onChange={event => change('quantity', event.target.value)} /></label> : null}
        {problem.code === 'duplicate' ? <><p>When: {problem.prior?.savedAt || problem.prior?.workDate || 'unverified'} · By: {problem.prior?.savedByDisplayName || problem.prior?.savedBy || 'unverified'} · Completion ID: {problem.prior?.completionId || problem.prior?.id || 'unverified'} · Shift: {problem.prior?.shift || 'unverified'}</p>{onReject ? <button className="btn danger" disabled={busy} onClick={() => execute(onReject)}>Reject row</button> : null}</> : problem.code === 'needs_verify' ? <button className="btn" disabled={busy} onClick={() => execute(onVerify)}>Verify ERP</button> : <><label>{saveWarningIssue(problem) ? 'Remark (optional)' : 'Remark (minimum 8 characters)'}<textarea className="input textarea" maxLength={1000} value={input.remark || ''} onChange={event => update(problem.code, { remark: event.target.value })} /></label><label className="issue-checkbox"><input type="checkbox" checked={Boolean(input.confirmed && input.snapshot === snapshot)} onChange={event => update(problem.code, { confirmed: event.target.checked })} /> I checked this issue and confirm the current values</label></>}
        {mode === 'annotation' ? <label>Issue to update<select className="input" value={row.annotationIssueCode || 'remark_update'} onChange={event => change('annotationIssueCode', event.target.value)}><option value="remark_update">General remark</option>{[...new Map((row.resolutionHistory || []).map(value => [value.code, value])).values()].filter(value => value.code !== 'remark_update').map(value => <option key={value.code} value={value.code}>{value.title || value.code}</option>)}</select></label> : null}
        {mode === 'annotation' ? <label>Local Job No (optional)<input className="input" type="number" min="1" value={row.localJobNumber || ''} onChange={event => change('localJobNumber', event.target.value)} /></label> : null}
        <button className="btn secondary compact-btn" disabled={busy} onClick={() => execute(() => navigator.clipboard.writeText(JSON.stringify({ code: problem.code, reason: problem.reason, file: row.fileName, page: row.page, jobCardNumber: row.jobCardNumber, operationId: row.selectedOperationId }, null, 2)))}>Copy details</button>
      </details></li>;
    })}</ol>}
    {failure ? <p role="alert" className="issue-caution">{failure}</p> : null}</div>
    <div className="modal-footer"><button className="btn secondary" disabled={busy} onClick={onClose}>Cancel / Leave pending</button>{!issues.some(problem => ['duplicate','needs_verify'].includes(problem.code)) ? <button className="btn" disabled={busy || !ready} onClick={() => execute(() => onSubmit(values))}>{busy ? <><span className="issue-spinner" aria-hidden="true" /> Working…</> : failure ? 'Retry' : sharedConfirmation ? 'Confirm & save to ERP' : mode === 'annotation' ? 'Save local update' : 'Confirm resolutions'}</button> : null}{busy ? <span role="status"><span className="issue-spinner" /> Action in progress…</span> : null}</div>
  </section></div>;
}
