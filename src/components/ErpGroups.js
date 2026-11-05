'use client';
import Link from 'next/link';
import { requestJson } from '@/lib/client-request.mjs';
import { takePrefetchedGroup, clearGroupPrefetch } from '@/lib/group-prefetch.mjs';
import { createGroupListRefresh, nextPendingGroup, captureGroupScroll, restoreGroupScroll } from '@/lib/group-list-state.mjs';
import { canIgnoreEntry } from '@/lib/handled-source.mjs';
import IgnoreConfirmation from './IgnoreConfirmation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ErpRejectionPopup from './ErpRejectionPopup';
import GroupAiSuggestions from './GroupAiSuggestions';
import GroupReview from './GroupReview';
import SectionTotal from './SectionTotal';
import { isCompletedWork, needsWork } from '@/lib/completed-work.mjs';
import { liveModeEnabled } from '@/lib/write-mode.mjs';

async function request(url, options = {}) {
  const { timeoutMs, usePrefetch, ...fetchOptions } = options;
  const warm = usePrefetch && takePrefetchedGroup(url);
  if (warm) return await warm;
  return requestJson(url, { ...fetchOptions, timeoutMs: timeoutMs ?? (options.method === 'POST' ? 310000 : 90000) });
}
const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const active = row => ['QUEUED', 'RUNNING'].includes(row.queueStatus) || row.status === 'SENDING';
const outcome = row => row.status === 'SAVED' ? 'Saved' : row.status === 'VERIFICATION_REQUIRED' || row.queueStatus === 'VERIFICATION_REQUIRED' ? 'Needs Verify' : active(row) ? 'Saving' : row.queueStatus === 'CONFIRMATION_REQUIRED' ? 'Blocked: fresh confirmation required' : row.issue ? 'Blocked' : row.groupMappingConfirmed ? 'Group confirmed' : 'Needs decision';

export default function ErpGroups({ configured, onReview, revision, onChanged }) {
  const [groups, setGroups] = useState([]);
  const [selected, setSelected] = useState('');
  const [rowsKey, setRowsKey] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [groupsError, setGroupsError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const groupSnapshot = useRef([]);
  const groupListElement = useRef(null);
  const pendingScroll = useRef(null);
  const listController = useRef(null);
  const listLoading = useRef(false);
  const resumeList = useRef(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState('');
  const rowRequests = useRef(new Map());
  const completedRows = useRef(new Set());
  const lastRowRevision = useRef(revision);
  const listSequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ignoreTarget, setIgnoreTarget] = useState(null);
  const [submission, setSubmission] = useState(null);
  const [groupEditing, setGroupEditing] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState(null);
  const [excess, setExcess] = useState(null);
  const [excessChecks, setExcessChecks] = useState({});
  const [excessApproved, setExcessApproved] = useState(false);
  const [excessRemark, setExcessRemark] = useState('');
  const [repairRows, setRepairRows] = useState([]);
  const [repairTotal, setRepairTotal] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const sequence = useRef(0);
  const selection = useRef('');
  const selectionTouched = useRef(false);
  const knownRowsKey = useRef('');
  const shownRejections = useRef(new Set());
  useEffect(() => { groupSnapshot.current = groups; }, [groups]);
  useLayoutEffect(() => {
    restoreGroupScroll(groupListElement.current, pendingScroll.current);
    pendingScroll.current = null;
  }, [groups]);
  const refresh = useCallback(async ({ signal, usePrefetch = false } = {}) => {
    const ticket = ++listSequence.current;
    if (!usePrefetch) clearGroupPrefetch();
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const mergePage = createGroupListRefresh(groupSnapshot.current);
    let cursor = null;
    const current = () => ticket === listSequence.current && !readSignal.aborted;
    const publish = body => {
      cursor = body.nextCursor || null;
      const previous = groupSnapshot.current;
      const visible = mergePage(body);
      pendingScroll.current ||= captureGroupScroll(groupListElement.current, previous, visible);
      groupSnapshot.current = visible;
      setGroups(visible);
      const next = nextPendingGroup(previous, visible, selection.current, { preferUnfinished: !selectionTouched.current });
      selection.current = next; setSelected(next);
      if (!next) { setRows([]); setRowsKey(''); }
      setLoading(false);
    };
    const continuePages = async () => {
      if (!cursor || !current()) return;
      listLoading.current = true;
      setLoadingMore(true); setMoreError('');
      try {
        while (cursor && current()) {
          const body = await request(`/api/entries/groups?cursor=${encodeURIComponent(cursor)}`, { signal: readSignal });
          if (!current()) return;
          publish(body);
        }
      } catch (error) {
        if (current()) setMoreError(error.message);
      } finally {
        if (current()) { listLoading.current = false; setLoadingMore(false); }
      }
    };
    resumeList.current = continuePages;
    listLoading.current = true;
    setLoading(true);
    setLoadingMore(false); setMoreError('');
    try {
    const body = await request('/api/entries/groups', { signal: readSignal, usePrefetch });
    if (!current()) return body;
    setGroupsError('');
    publish(body);
    if (cursor) void continuePages();
    else listLoading.current = false;
    return body;
    } catch (error) {
      if (current() && error.name !== 'AbortError') { setGroupsError(error.message); listLoading.current = false; }
      throw error;
    } finally { if (current()) setLoading(false); }
  }, []);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    queueMicrotask(() => { if (!stopped) refresh({ signal: controller.signal, usePrefetch: true }).catch(() => {}); });
    return () => { stopped = true; controller.abort(); };
  }, [revision, refresh]);
  useEffect(() => () => { listController.current?.abort(); }, []);
  const loadRows = useCallback((key, signal) => {
    let record = rowRequests.current.get(key);
    if (!record || record.signal?.aborted) {
      record = { signal };
      record.promise = request(`/api/entries/groups?key=${encodeURIComponent(key)}`, { signal, usePrefetch: true }).finally(() => {
        if (rowRequests.current.get(key) === record) rowRequests.current.delete(key);
      });
      rowRequests.current.set(key, record);
    }
    // Every selection gets a fresh consumer ticket, even when adopting an
    // existing network request. A -> B -> A must not retain A's obsolete ticket.
    const ticket = ++sequence.current;
    if (knownRowsKey.current !== key) setRowsLoading(true);
    setRowsError('');
    const pending = (async () => {
    try {
      const body = await record.promise;
      if (!signal?.aborted && sequence.current === ticket && selection.current === key) {
        setRows(body.rows.filter(row => needsWork(row) && !completedRows.current.has(row.id))); setRowsKey(key); knownRowsKey.current = key;
      }
    } catch (error) {
      if (!signal?.aborted && sequence.current === ticket && selection.current === key && error.name !== 'AbortError') setRowsError(error.message);
      throw error;
    } finally {
      if (sequence.current === ticket) setRowsLoading(false);
    }
    })();
    return pending;
  }, []);
  useEffect(() => {
    selection.current = selected;
    if (!selected) return;
    let stopped = false;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!stopped) loadRows(selected, controller.signal).catch(() => {});
    });
    return () => { stopped = true; controller.abort(); };
  }, [selected, loadRows]);
  useEffect(() => {
    if (lastRowRevision.current === revision) return;
    lastRowRevision.current = revision;
    let stopped = false;
    queueMicrotask(() => { if (!stopped && selected && selection.current === selected) loadRows(selected).catch(() => {}); });
    return () => { stopped = true; };
  }, [revision, selected, loadRows]);
  async function reloadGroup(key) {
    await Promise.all([refresh(), key && selection.current === key ? loadRows(key) : Promise.resolve()]);
    Promise.resolve(onChanged?.()).catch(() => setError('Workspace refresh is delayed. Saved queue status remains available here.'));
  }
  function acknowledgeQueue(key, result) {
    const queued = new Set((result.results || []).filter(row => row.status === 'QUEUED').map(row => row.id));
    if (!queued.size) return;
    if (selection.current === key) setRows(current => current.map(row => queued.has(row.id) ? { ...row, queueStatus: 'QUEUED', submitEligible: false } : row));
    setGroups(current => current.map(group => group.key === key ? { ...group, status: 'Saving' } : group));
  }
  function refreshAfterSave(key) {
    reloadGroup(key).catch(() => setError('Save queue accepted. Group refresh is delayed; saving status will update automatically.'));
  }
  // Only monitor active work. Existing queue recovery remains responsible for
  // durable leases and never retries an uncertain ERP write.
  const saving = groups.some(group => group.status === 'Saving') || (rowsKey === selected && rows.some(active));
  useEffect(() => {
    if (!saving) return;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        // Dashboard owns queue recovery. This panel only reads progress, avoiding
        // a second resume request for the same worker on every polling tick.
        const snapshot = await request('/api/entries/save-queue');
        setSubmission(current => current ? { ...current, results: current.results.map(result => snapshot.results.find(latest => latest.jobId && latest.jobId === result.jobId) || result) } : current);
        const persisted = new Map((snapshot.entries || []).map(row => [row.id, row]));
        for (const row of persisted.values()) if (isCompletedWork(row)) completedRows.current.add(row.id);
        setRows(current => current.map(row => {
          const latest = persisted.get(row.id);
          return latest ? { ...row, status: latest.status, queueStatus: latest.saveQueue?.status || null,
            completionId: latest.completionId || null, existingCompletion: latest.existingCompletion,
            submitEligible: row.submitEligible && !latest.saveQueue?.status } : row;
        }).filter(needsWork));
        await Promise.all([listLoading.current ? Promise.resolve() : refresh(), selection.current ? loadRows(selection.current) : Promise.resolve()]); }
      catch (error) { setError(error.message); }
      finally { polling = false; }
    }, 2500);
    return () => clearInterval(timer);
  }, [saving, refresh, loadRows]);
  useEffect(() => {
    if (rowsKey !== selected || repairRows.length) return;
    const rejected = rows.find(row => row.status === 'ERP_REJECTED' && !shownRejections.current.has(`${row.id}:${row.rejectionAttemptId}`));
    if (!rejected) return;
    const key = `${rejected.id}:${rejected.rejectionAttemptId}`;
    shownRejections.current.add(key);
    let stopped = false;
    request(`/api/entries/groups?rowId=${encodeURIComponent(rejected.id)}`).then(body => { if (!stopped) { setRepairRows([body.row]); setRepairTotal(1); } }).catch(error => { if (!stopped) setError(error.message); });
    return () => { stopped = true; };
  }, [rows, rowsKey, selected, repairRows.length]);
  const group = groups.find(item => item.key === selected);
  const currentRows = group?.pending === 0 ? [] : rowsKey === selected ? rows : [];
  const pendingReview = currentRows.filter(row => row.status === 'PENDING_REVIEW' && !row.groupMappingConfirmed && !active(row));
  const verify = currentRows.filter(row => outcome(row) === 'Needs Verify').length;
  const blocked = currentRows.filter(row => outcome(row).startsWith('Blocked')).length;
  async function ignoreRow(row) {
    setBusy(true); setError('');
    try {
      await request(`/api/entries/${row.id}/ignore`, post({}));
      setIgnoreTarget(null);
      setRows(current => current.filter(item => item.id !== row.id));
      setAiSuggestion(null); setExcess(null);
      await reloadGroup(selected);
    } catch (error) { setError(error.message); throw error; }
    finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setError('');
    try {
      const key = selected;
      const result = await request('/api/entries/groups/submit', post({ key }));
      setSubmission({ key, ...result });
      acknowledgeQueue(key, result);
      refreshAfterSave(key);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function automate() {
    setBusy(true); setError('');
    try {
      const key = selected;
      const results = []; let queued = 0, remaining;
      do {
        const result = await request('/api/entries/groups/process', post({ key, excludeIds: results.map(row => row.id) }));
        results.push(...result.results); queued += result.queued; remaining = result.remaining;
        setSubmission({ key, ...result, queued, results, message: `${queued} documents queued${remaining ? `; ${remaining} remaining` : ''}.` });
        if (remaining && !result.results.length) throw new Error('Processing paused. Refresh and resume the remaining documents.');
      } while (remaining);

      await reloadGroup(key);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function saveRow(row) {
    setBusy(true); setError('');
    try {
      const key = selected;
      const result = await request('/api/entries/save-queue', post({ ids: [row.id], directSave: false }));
      setSubmission({ key, ...result });
      acknowledgeQueue(key, result);
      refreshAfterSave(key);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function review(row) {
    setBusy(true); setError('');
    try { const body = await request(`/api/entries/groups?rowId=${encodeURIComponent(row.id)}`); if (isCompletedWork(body.row)) { await reloadGroup(selected); return; } if (['ERP_REJECTED', 'VERIFICATION_REQUIRED'].includes(body.row.status)) { setRepairRows([body.row]); setRepairTotal(1); } else await onReview({ ...body.row, ...(aiSuggestion?.key === selected ? aiSuggestion.autoSelection : {}), ...(aiSuggestion?.key === selected ? aiSuggestion.reviewSelection : {}) }); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function prepareExcess() {
    setBusy(true); setError('');
    try { const result = await request('/api/entries/groups/excess', post({ key: selected, action: 'preview' })); setExcess({ key: selected, ...result }); setExcessChecks({}); setExcessApproved(false); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function approveExcess() {
    setBusy(true); setError('');
    try {
      const approvals = excess.results.filter(row => row.status === 'NEEDS_APPROVAL' && excessChecks[`${row.id}:${row.token}`]).map(row => ({ id: row.id, token: row.token, confirmed: true, overQuantityOverride: excessApproved, remark: excessRemark }));
      const result = await request('/api/entries/groups/excess', post({ key: selected, action: 'approve', approvals }));
      setSubmission({ key: selected, ...result }); setExcess(null);
      await reloadGroup(selected);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function fixReason(code) {
    setBusy(true); setError('');
    try {
      const candidates = currentRows.filter(row => row.rejectionCode === code && row.status === 'ERP_REJECTED');
      const full = await Promise.all(candidates.map(row => request(`/api/entries/groups?rowId=${encodeURIComponent(row.id)}`)));
      full.forEach(body => shownRejections.current.add(`${body.row.id}:${body.row.attemptId}`));
      setRepairRows(full.map(body => body.row)); setRepairTotal(full.length);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  async function nextRepair() { setRepairRows(value => value.slice(1)); await reloadGroup(selected); }
  return <section className="erp-groups-workspace">
    {repairRows.length ? <ErpRejectionPopup key={repairRows[0].id} row={repairRows[0]} suggestion={aiSuggestion?.key === selected ? aiSuggestion.rejection : null} position={`${repairTotal - repairRows.length + 1}/${repairTotal} — confirm each row`} onClose={() => nextRepair().catch(error => setError(error.message))} onDone={nextRepair} /> : null}
    <aside className={`erp-groups-panel ${collapsed ? 'collapsed' : ''}`} aria-label="ERP groups">
      <div className="erp-groups-heading"><h2>ERP groups</h2><button type="button" className="btn secondary compact-btn group-collapse" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>{collapsed ? 'Show groups' : 'Collapse'}</button></div><p className="help">Unfinished groups first · latest PDFs first. Completed groups below. <Link href="/pdf/save-report">View saved entries ↗</Link></p>
      <div className="erp-group-list" ref={groupListElement}>{groups.map(item => <button type="button" key={item.key} data-group-key={item.key} aria-pressed={item.key === selected} className={`erp-group-choice ${item.key === selected ? 'active' : ''}`} onClick={() => { selectionTouched.current = true; if (selection.current === item.key) return; selection.current = item.key; setSelected(item.key); setGroupEditing(false); setRowsKey(''); knownRowsKey.current = ''; setRowsError(''); setError(''); setExcess(null); setSubmission(null); }}><strong>{item.individual ? 'Individual review' : `JC ${item.jobCardNumber || 'missing'}`} · {item.pending > 0 ? `${item.pending} Pending` : `${item.saved || 0} Saved`}</strong><small>{item.fileName}{item.sourceJobLabel ? ` · ${item.sourceJobLabel}` : ''}</small><span className="pill">{item.pending > 0 ? 'Pending' : 'Completed'}</span>{item.pending > 0 ? <span className="pill">{item.status}</span> : null}</button>)}{loading ? <p>Loading groups…</p> : groupsError ? <div role="alert"><p>Groups could not be loaded: {groupsError}</p><button type="button" className="btn secondary" onClick={() => refresh().catch(() => {})}>Retry loading groups</button></div> : moreError ? <div role="alert"><p>Older groups could not be loaded: {moreError}</p><button type="button" className="btn secondary" onClick={() => resumeList.current?.()}>Retry older groups</button></div> : loadingMore ? <p role="status">Loading older groups in the background? You can work with the groups already shown.</p> : !groups.length ? <p>No groups available.</p> : null}</div>
    </aside>
    <div className="erp-group-detail">
      <div className="card-head"><div><h2>ERP group entries</h2><p>{group ? `${group.individual ? 'Individual review' : `JC ${group.jobCardNumber || 'missing'}`} · ${group.fileName}${group.sourceJobLabel ? ` · ${group.sourceJobLabel}` : ''}` : 'Select an ERP group'}</p></div><button className="btn secondary" disabled={busy} onClick={async () => { setBusy(true); try { await reloadGroup(selected); } catch (error) { setError(error.message); } finally { setBusy(false); } }}>Refresh</button></div>
      {error ? <p role="alert">{error}</p> : null}
      {group?.pending === 0 ? <div className="completed-work-summary"><strong>Completed group · {group.saved || 0} saved rows</strong><ul>{(group.completed?.records || []).map(record => <li key={`${record.id}:${record.completionId}`}>Page {record.page || '—'} · Qty {record.quantity} · Saved by {record.savedBy} · ERP completion {record.completionId}</li>)}</ul><Link href="/pdf/save-report">View full saved history</Link></div> : null}
      {submission ? <div role="status"><p>Last group run: {submission.results.filter(row => row.status === 'SAVED').length} saved · {submission.results.filter(row => row.status === 'ALREADY_SAVED').length} already saved · {submission.results.filter(row => ['BLOCKED', 'HELD', 'CONFIRMATION_REQUIRED', 'VERIFICATION_REQUIRED', 'ERP_REJECTED'].includes(row.status)).length} need review · {submission.results.filter(row => row.status === 'SKIPPED').length} skipped · {submission.results.filter(row => row.retried).length} retried · {submission.results.filter(row => ['QUEUED', 'RUNNING', 'PREPARING'].includes(row.status)).length} saving</p>{submission.results.filter(result => ['BLOCKED', 'SKIPPED', 'HELD', 'CONFIRMATION_REQUIRED', 'VERIFICATION_REQUIRED', 'ERP_REJECTED'].includes(result.status)).map(result => <p key={result.id}>{result.fileName || group?.fileName} · Page {result.page ?? '?'} · {result.sourceRow || result.id} · {result.stage || 'validation'}: {result.reason || result.message} {result.recommendedAction || ''}</p>)}</div> : null}
      {group ? <>{[...new Set(currentRows.map(row => row.rejectionCode).filter(Boolean))].map(code => <button className="btn secondary" key={code} disabled={busy} onClick={() => fixReason(code)}>Fix all same reason: {code} ({currentRows.filter(row => row.rejectionCode === code).length})</button>)}<p role="status">{group.pending} pending · {rowsKey === selected ? `${blocked} need attention · ${verify} Needs Verify` : "Pending row checks not loaded yet"}</p>
        {rowsKey === selected && !group.individual ? <SectionTotal key={`section-total:${selected}`} rows={currentRows} onReview={review} disabled={busy || !configured.erpLoggedIn} onCombine={async body => { setBusy(true); try { const result = await request('/api/entries/section-total', { ...post(body), timeoutMs: 45000 }); setAiSuggestion(null); setRows(current => current.filter(row => !body.rows.some(source => source.id === row.id))); rowRequests.current.delete(selected); reloadGroup(selected).catch(() => setError('Rows combined successfully. Group refresh is delayed; reload this group before another action.')); return result; } finally { setBusy(false); } }} /> : null}
        {pendingReview.length > 0 ? <GroupAiSuggestions key={`ai-suggestions:${selected}`} groupKey={selected} editing={groupEditing} onSuggestions={body => setAiSuggestion({ ...body, key: selected })} /> : null}
        {pendingReview.length > 0 && !group.individual ? <GroupReview key={`${selected}:${aiSuggestion?.key === selected ? `${aiSuggestion.cacheKey}:${JSON.stringify(aiSuggestion.reviewSelection || {})}` : "manual"}`} initialSelection={aiSuggestion?.key === selected ? { ...aiSuggestion.autoSelection, ...aiSuggestion.reviewSelection } : {}} suggestions={aiSuggestion?.key === selected ? aiSuggestion : null} onEditingChange={setGroupEditing} rows={pendingReview} disabled={busy || !configured.erpLoggedIn} onConfirm={async body => { setBusy(true); try { const result = await request('/api/entries/group-review', post(body)); await reloadGroup(selected); return result; } finally { setBusy(false); } }} /> : null}
        {rowsKey !== selected && rowsError ? <div role="alert"><p>Pending group rows could not be loaded: {rowsError}</p><button className="btn secondary" disabled={rowsLoading} onClick={() => loadRows(selected).catch(() => {})}>Retry loading group rows</button></div> : rowsLoading || rowsKey !== selected ? <p className="workspace-loading" role="status">Loading pending group rows…</p> : <div className="erp-group-table-wrap"><table className="erp-group-table"><thead><tr>{['Page / row', 'Qty', 'Date', 'Shift', 'Status', 'Issue / result', 'Details'].map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{currentRows.map(row => <tr key={row.id}><td>{row.page} · {row.sourceRow}</td><td>{row.quantity ?? '?'}</td><td>{row.workDate || '?'}</td><td>{row.shift || 'Day'}</td><td><strong>Pending</strong><br />{outcome(row)}</td><td>{row.completionId ? `ERP completion ${row.completionId}` : row.issue || '—'}{row.automaticIssues?.length ? <details><summary>Automatic processing checks ({row.automaticIssues.length})</summary><ul>{row.automaticIssues.map((problem, index) => <li key={`${problem.code}:${index}`}>{problem.reason} {problem.action}</li>)}</ul></details> : null}</td><td><button className="btn secondary compact-btn" disabled={busy || active(row)} onClick={() => row.submitEligible ? saveRow(row) : review(row)}>{row.submitEligible ? 'Save row' : row.status === 'ERP_REJECTED' ? 'Fix rejection' : outcome(row) === 'Needs Verify' ? 'Verify / details' : 'Review row'}</button>{canIgnoreEntry(row) ? <button className="btn secondary compact-btn" disabled={busy || !configured.erpLoggedIn} onClick={() => setIgnoreTarget(row)}>Ignore</button> : null}</td></tr>)}</tbody></table></div>}
        {!group.individual ? <div className="group-excess-controls"><button className="btn secondary" disabled={busy || !currentRows.some(row => row.groupMappingConfirmed && ['MATCHED', 'PENDING_REVIEW'].includes(row.status))} onClick={prepareExcess}>Check fresh excess for this group</button>
        {excess?.key === selected ? <><div>{excess.results.map(row => <p key={row.id}>{row.status === 'NEEDS_APPROVAL' ? <label><input type="checkbox" checked={Boolean(excessChecks[`${row.id}:${row.token}`])} onChange={event => setExcessChecks(value => ({ ...value, [`${row.id}:${row.token}`]: event.target.checked }))} />Page {row.page} · {row.sourceRow}: Qty {row.quantity}, pending {row.pendingQty}, excess {row.excessQty} — I checked this row</label> : `Row ${row.id}: ${row.reason}`}</p>)}</div><label>Excess approval remark (8+ characters)<textarea className="input textarea" maxLength={1000} value={excessRemark} onChange={event => setExcessRemark(event.target.value)} /></label><label><input type="checkbox" checked={excessApproved} onChange={event => setExcessApproved(event.target.checked)} />Approve excess for this group — checked rows only</label><button className="btn" disabled={busy || !liveModeEnabled(configured.pdfWriteMode) || !excessApproved || excessRemark.trim().length < 8 || !excess.results.some(row => row.status === 'NEEDS_APPROVAL' && excessChecks[`${row.id}:${row.token}`])} onClick={approveExcess}>Approve checked excess &amp; submit</button></> : null}</div> : null}
        <button className="btn" disabled={busy || !configured.erpLoggedIn || !liveModeEnabled(configured.pdfWriteMode) || !currentRows.some(row => row.status === 'PENDING_REVIEW' || row.submitEligible)} onClick={automate}>Automatically process &amp; save group</button>
        <p>Reliable source matches save automatically. Ambiguous mappings and uncertain writes stay available for review.</p>
        <button className="btn" disabled={busy || !configured.erpLoggedIn || !liveModeEnabled(configured.pdfWriteMode) || !currentRows.some(row => row.submitEligible)} onClick={submit}>Submit group to ERP</button>
        {!liveModeEnabled(configured.pdfWriteMode) ? <p>ERP submission requires live write mode.</p> : null}
      </> : null}
    </div>
    {ignoreTarget ? <IgnoreConfirmation source={ignoreTarget} onClose={() => setIgnoreTarget(null)} onConfirm={() => ignoreRow(ignoreTarget)} /> : null}
  </section>;
}
