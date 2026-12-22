"use client";

import { useEffect, useState } from 'react';
import { selectReviewCard, reviewSelectionIssue } from '@/lib/erp-review-selection.mjs';
import { groupReviewBlock, groupReviewSnapshot, groupConfirmationValid } from '@/lib/group-review.mjs';
import { eligibleMachines } from '@/lib/production-policy.mjs';
import { jobIdentityConflict } from '@/lib/job-number-review.mjs';
import SectionTotal from './SectionTotal';
import { requestJson } from '@/lib/client-request.mjs';

export default function GroupReview({ rows, disabled, onConfirm, onCombine, onReview, initialSelection = {}, suggestions = null, onEditingChange }) {
  const first = rows[0];
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(() => selectReviewCard({}, {
    jobCardNumber: initialSelection.jobCardNumber || first.jobCardNumber || first.autoReadiness?.suggestedJobCardNumber || '',
    cardKey: initialSelection.jobCardKey || first.jobCardKey || first.autoReadiness?.suggestedJobCardKey || '',
  }, false));
  const jc = selection.jobCardNumber;
  const jcKey = selection.jobCardKey;
  const [party, setParty] = useState(initialSelection.clientName || first.clientName || '');
  const [options, setOptions] = useState(null);
  const [machineOptions, setMachineOptions] = useState([]);
  const [machineError, setMachineError] = useState('');
  const [machineSettled, setMachineSettled] = useState(false);
  const [machineRetry, setMachineRetry] = useState(0);
  const [operation, setOperation] = useState(String(initialSelection.selectedOperationId || first.autoReadiness?.suggestedOperationId || first.selectedOperationId || ''));
  const [machine, setMachine] = useState(String(initialSelection.actualMachineId || first.autoReadiness?.suggestedMachineId || first.actualMachineId || ''));
  const [conflictNote, setConflictNote] = useState('');
  const [remark, setRemark] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [byName, setByName] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState([]);
  const eligibleRows = rows.filter(row => !groupReviewBlock(row));
  const blockedRows = rows.filter(row => groupReviewBlock(row));
  const missingNumber = !Number(first.jobNumber);
  useEffect(() => {
    if (!open || !Number(jc)) return;
    const controller = new AbortController();
    const key = jcKey || (Number(jc) === Number(first.jobCardNumber || first.autoReadiness?.suggestedJobCardNumber) ? first.jobCardKey || first.autoReadiness?.suggestedJobCardKey : '');
    const params = new URLSearchParams({ includeMachines: '0', ...(key ? { cardKey: key } : {}) });
    requestJson(`/api/erp/job-cards/${Number(jc)}/options?${params}`, { signal: controller.signal, timeoutMs: 90_000 }).then(body => {
      if (controller.signal.aborted) return;
      setOptions(body); setError('');
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [open, jc, jcKey, first.jobCardNumber, first.jobCardKey, first.autoReadiness?.suggestedJobCardNumber, first.autoReadiness?.suggestedJobCardKey]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    requestJson('/api/erp/machines', { signal: controller.signal, timeoutMs: 20_000 }).then(body => {
      if (controller.signal.aborted) return;
      setMachineOptions(body.machines); setMachineError(''); setConfirmed(false);
    }).catch(error => { if (!controller.signal.aborted) setMachineError(`ERP machine list is unavailable. ${error.message}`); })
      .finally(() => { if (!controller.signal.aborted) setMachineSettled(true); });
    return () => controller.abort();
  }, [open, machineRetry]);
  const machines = eligibleMachines(machineOptions, first);
  const conflictRows = options?.card ? eligibleRows.filter(row => jobIdentityConflict({ ...row, clientName: party.trim() || row.clientName, jobCardNumber: Number(jc) }, options.card)) : [];
  const conflictSources = [...new Set(conflictRows.map(row => `${row.jobName || 'Name missing'} · ${party.trim() || row.clientName || 'Party missing'}`))];
  const selectionIssue = reviewSelectionIssue({ ...selection, jobCardKey: options?.card?.cardKey || jcKey, selectedOperationId: operation, actualMachineId: machine,
    jobCardSelectionConfirmed: selection.jobCardSelectionConfirmed || confirmed }, { requireExplicit: true, card: options?.card, operations: options?.operations, machines });
  async function confirm() {
    setError('');
    try {
      if (selectionIssue) throw new Error(selectionIssue.reason);
      if (!eligibleRows.length) throw new Error('No rows eligible for group confirmation.');
      const result = await onConfirm({ rows: eligibleRows.map(row => ({ id: row.id, snapshot: row.reviewSnapshot || groupReviewSnapshot(row) })), jobCardNumber: Number(jc), jobCardKey: options.card.cardKey, selectedOperationId: Number(operation), actualMachineId: Number(machine), confirmed, jobNumberMatchConfirmed: confirmed, confirmByName: byName, remark, conflictResolutionNote: conflictNote, ...(party.trim() ? { clientName: party.trim() } : {}) });
      setResults(result?.results || []);
      if (onEditingChange) { setOpen(false); onEditingChange(false); }
    } catch (error) { setError(error.message); }
  }
  return <section className="group-review">
    <SectionTotal rows={rows} disabled={disabled} onReview={onReview} onCombine={onCombine ? async body => {
      const result = await onCombine(body);
      setConfirmed(false); setOpen(false); setResults([]); onEditingChange?.(false);
      return result;
    } : null} />
    {first.sectionTotal ? <p className="group-review-row-note">{first.sectionTotal.label || first.sectionTotal.alphabet} · {first.sectionTotal.rowCount} source rows · Total {first.quantity} · one ERP entry</p> : null}
    <div className="group-review-heading"><div><strong>JC {first.jobCardNumber || first.autoReadiness?.suggestedJobCardNumber || 'missing'} · {rows.length} pending rows</strong><small>{first.fileName} · {missingNumber ? first.jobName : `PDF Job ${first.jobNumber}`} · {rows.filter(row => row.groupMappingConfirmed ?? groupConfirmationValid(row)).length} mapping confirmed · qty, duplicate, pending and date checked per row</small></div><button type="button" className="btn secondary compact-btn" disabled={disabled || !eligibleRows.length || eligibleRows.length > 100} onClick={() => { setOpen(value => !value); onEditingChange?.(!open); setOptions(null); setMachineOptions([]); setMachineError(''); setMachineSettled(false); setConfirmed(false); }}>{open ? 'Close group review' : 'Confirm group'}</button></div>
    {blockedRows.map(row => <p key={row.id} className="group-review-row-note">Page {row.page} · {row.sourceRow} · {groupReviewBlock(row)}</p>)}
    {open ? <div className="group-review-fields">
      {suggestions ? <p>Suggested fields are editable. Group confirmation is still required.{suggestions.jobCards?.some(item => item.autoSelected && Number(item.jobCardNumber) === Number(jc)) ? ' JC: auto-selected.' : ''}{suggestions.operation?.autoSelected && Number(suggestions.operation.operationId) === Number(operation) ? ' Operation: auto-selected.' : ''}{suggestions.machine?.autoSelected && Number(suggestions.machine.machineId) === Number(machine) ? ' Machine: auto-selected.' : ''}{suggestions.party?.autoSelected && suggestions.party.partyName === party ? ' Party: auto-selected.' : ''}</p> : null}
      <label>ERP JC<input className="input" type="number" min="1" value={jc} onChange={event => { setSelection(selectReviewCard(selection, { jobCardNumber: event.target.value })); setError(''); setOptions(null); setOperation(''); setMachine(''); setConfirmed(false); }} /></label>
      {options ? <p>{options.card.jobName} · {options.card.clientName} · JC {options.card.jobCardNumber}</p> : null}
      <label>Operation<select className="input" value={operation} onChange={event => { setOperation(event.target.value); setConfirmed(false); setError(''); }}><option value="">Select operation</option>{options?.operations.map(item => <option key={item.operationId} value={item.operationId}>{item.operationName} · {item.component || 'Item not recorded'} · #{item.operationId}</option>)}</select></label>
      <label>Machine<select className="input" value={machine} onChange={event => { setMachine(event.target.value); setConfirmed(false); setError(''); }}><option value="">Select machine</option>{machines.map(item => <option key={item.id} value={item.id}>{item.name} · #{item.id}</option>)}</select></label>
      {!machineSettled ? <p role="status">Loading ERP machines…</p> : null}
      {machineError ? <div role="alert"><p>{machineError}</p><button type="button" className="btn secondary compact-btn" onClick={() => { setMachineError(''); setMachineSettled(false); setMachineRetry(value => value + 1); }}>Retry machines</button></div> : null}
      <label>Party / alias (check against PDF)<input className="input" value={party} maxLength={1000} onChange={event => { setParty(event.target.value); setConfirmed(false); }} /></label>
      <label>Review remark (optional)<input className="input" value={remark} maxLength={1000} onChange={event => setRemark(event.target.value)} /></label>
      {conflictRows.length ? <div className="group-review-row-note" role="status"><strong>Resolve name/party conflict once for {conflictRows.length} rows</strong><p>PDF: {conflictSources.join(' / ')}</p><p>ERP: {options.card.jobName} · {options.card.clientName}</p><p>Confirm that this ERP Job Card is correct despite the difference. An optional note will be recorded on each affected row; quantity, date, duplicate and pending checks still run separately.</p></div> : null}
      <label>Shared job name/party resolution note (optional)<textarea className="input textarea" value={conflictNote} placeholder="After checking the PDF and ERP, explain the name/party difference for this group" maxLength={1000} onChange={event => { setConflictNote(event.target.value); setConfirmed(false); }} /></label>
      {missingNumber ? <label><input type="checkbox" checked={byName} onChange={event => setByName(event.target.checked)} /> Confirm by name — PDF Job No is missing</label> : null}
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I checked the JC, PDF job-number match, operation, machine and party, including any name/party difference, for these {eligibleRows.length} eligible rows.</label>
      <button type="button" className="btn compact-btn" disabled={disabled || !eligibleRows.length || !options?.card?.cardKey || Boolean(selectionIssue) || !confirmed || (missingNumber && !byName)} onClick={confirm}>Confirm group</button>
      {error ? <p role="alert">{error}</p> : null}
      {results.filter(result => result.holds?.length).map(result => <p key={result.id}>Page {rows.find(row => row.id === result.id)?.page} · {result.holds.map(hold => hold.reason).join(' · ')}</p>)}
    </div> : null}
  </section>;
}
