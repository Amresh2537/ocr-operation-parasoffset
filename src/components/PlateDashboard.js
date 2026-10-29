'use client';
import Image from 'next/image';
import { requestJson } from '@/lib/client-request.mjs';
import { readPlateRegister } from '@/lib/plate-list.mjs';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import SidebarIcon from '@/components/SidebarIcon';
import PlateConnections from '@/components/PlateConnections';
import PlateJobCardSelect from '@/components/PlateJobCardSelect';
import { plateRowDone, plateRowApproved, plateVisibleRows } from '@/lib/plate-progress.mjs';
import { plateValidation, plateApprovalIssues } from '@/lib/plate-rules.mjs';
import { plateDate } from '@/lib/plate-erp-rules.mjs';
import { startPlateAutomation } from '@/lib/plate-automation-client.mjs';

const api = requestJson;
const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const editableFields = [['jobNumber', 'Register Job No.'], ['jobDescription', 'Job description'], ['component', 'Component / form'], ['writtenPlates', 'Plates'], ['size', 'Plate size'], ['specifications', 'CD / CP / other specifications'], ['workDate', 'Register date']];
const numericFields = new Set(['sets', 'colours', 'writtenPlates']);
const matchSourceKey = row => JSON.stringify([row.jobNumber, row.jobDescription, row.component, row.rawText, row.specifications, row.action]);
const savedInErp = record => record?.status === 'approved' && record?.erpStatus === 'saved';
function calendarDate(value) {
  try {
    const [day, month, year] = plateDate(value).split('/');
    return `${year}-${month}-${day}`;
  } catch { return ''; }
}
export default function PlateDashboard({ session, view = 'registers' }) {
  const router = useRouter();
  const [configured, setConfigured] = useState(null), [menuSearch, setMenuSearch] = useState('');
  const [imports, setImports] = useState([]), [current, setCurrent] = useState(null), [rows, setRows] = useState([]);
  const [matches, setMatches] = useState({});
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [dirty, setDirty] = useState(false), [activePage, setActivePage] = useState(1);
  const [automation, setAutomation] = useState(null), [automationStatus, setAutomationStatus] = useState('');
  const [selectedPointId, setSelectedPointId] = useState(null);
  const [reviewIssues, setReviewIssues] = useState([]);
  const [confirmation, setConfirmation] = useState(null);
  const popupRef = useRef(null);
  const automationReview = useRef({});
  useEffect(() => { automationReview.current = { current, dirty, busy }; }, [current, dirty, busy]);
  const [matchLoading, setMatchLoading] = useState({}), [matchSelections, setMatchSelections] = useState({}), [matchErrors, setMatchErrors] = useState({});
  const matchCache = useRef(new Map()), matchPending = useRef(new Set()), activeRegisterId = useRef(null), manualMatches = useRef(new Set()), sourceIdentities = useRef(new Map());
  const loadMatches = useCallback(async (snapshots, registerId, retryAi = false) => {
    for (const row of snapshots) {
      const cached = matchCache.current.get(matchSourceKey(row));
      if (!cached || activeRegisterId.current !== registerId || sourceIdentities.current.get(row.rowId) !== matchSourceKey(row)) continue;
      setMatches(previous => ({ ...previous, [row.rowId]: manualMatches.current.has(row.rowId) ? [...new Map([...cached.candidates, ...(previous[row.rowId] || [])].map(card => [card.cardKey, card])).values()] : cached.candidates }));
      setMatchSelections(previous => ({ ...previous, [row.rowId]: cached.selection }));
      if (cached.selection?.autoSelected) setRows(previous => previous.map(currentRow => currentRow.rowId === row.rowId && matchSourceKey(currentRow) === matchSourceKey(row) && !currentRow.cardKey && !currentRow.itemKey && !manualMatches.current.has(row.rowId) ? { ...currentRow, cardKey: cached.selection.cardKey, itemKey: cached.selection.itemKey, reviewed: false } : currentRow));
    }
    const pending = snapshots.filter(row => row.action !== 'cancelled' && (!matchCache.current.has(matchSourceKey(row)) || matchCache.current.get(matchSourceKey(row))?.selection?.aiStatus === 'running' || retryAi && matchCache.current.get(matchSourceKey(row))?.selection?.aiStatus === 'failed') && !matchPending.current.has(matchSourceKey(row)));
    if (!pending.length) return;
    for (const row of pending) matchPending.current.add(matchSourceKey(row));
    setMatchLoading(previous => ({ ...previous, ...Object.fromEntries(pending.map(row => [row.rowId, true])) }));
    try {
      for (let offset = 0; offset < pending.length; offset += 100) {
        const batch = pending.slice(offset, offset + 100);
        const body = await api('/api/plates/match', post({ rows: batch, retryAi }));
        for (const [index, row] of batch.entries()) {
          const result = body.matches[index];
          matchCache.current.set(matchSourceKey(row), result);
          if (activeRegisterId.current !== registerId || sourceIdentities.current.get(row.rowId) !== matchSourceKey(row)) continue;
          setMatches(previous => ({ ...previous, [row.rowId]: manualMatches.current.has(row.rowId) ? [...new Map([...result.candidates, ...(previous[row.rowId] || [])].map(card => [card.cardKey, card])).values()] : result.candidates }));
          setMatchSelections(previous => ({ ...previous, [row.rowId]: result.selection }));
          setMatchErrors(previous => ({ ...previous, [row.rowId]: '' }));
          if (result.selection?.autoSelected) {
            setRows(previous => previous.map(currentRow => currentRow.rowId === row.rowId && matchSourceKey(currentRow) === matchSourceKey(row) && !currentRow.cardKey && !currentRow.itemKey && !manualMatches.current.has(row.rowId)
              ? { ...currentRow, cardKey: result.selection.cardKey, itemKey: result.selection.itemKey, reviewed: false } : currentRow));
          }
        }
      }
    } catch (error) {
      if (activeRegisterId.current === registerId) { setMatchErrors(previous => ({ ...previous, ...Object.fromEntries(pending.map(row => [row.rowId, error.message])) })); setError(error.message); }
    } finally {
      for (const row of pending) matchPending.current.delete(matchSourceKey(row));
      if (activeRegisterId.current === registerId) setMatchLoading(previous => ({ ...previous, ...Object.fromEntries(pending.map(row => [row.rowId, false])) }));
    }
  }, []);
  const [liveWrites, setLiveWrites] = useState(false), [tallyDate, setTallyDate] = useState(''), [dailyTotal, setDailyTotal] = useState(null);
  const refreshConnections = useCallback(async () => {
    const body = await api('/api/plates/connections', { cache: 'no-store' });
    setConfigured(body.configured); setLiveWrites(body.configured.plateWritesEnabled);
    if (body.configured.ai?.enabled && body.configured.ai?.model) setError(previous => /AI extraction is disconnected|Select an extraction model/.test(previous) ? '' : previous);
    return body.configured;
  }, []);
  useEffect(() => {
    api('/api/plates/imports?summary=1').then(body => { setImports(body.imports); setLiveWrites(body.plateWritesEnabled); setAutomation(body.automation || null); }).catch(error => setError(error.message));
    api('/api/plates/connections', { cache: 'no-store' }).then(body => { setConfigured(body.configured); setLiveWrites(body.configured.plateWritesEnabled); }).catch(error => setError(error.message));
  }, []);
  const aiReady = Boolean(configured?.ai?.enabled && configured?.ai?.model);
  const driveReady = Boolean(configured?.driveAuth || configured?.googleConnected);
  const automaticFolder = automation?.folder || '';
  useEffect(() => {
    if (!automaticFolder || !driveReady) return;
    return startPlateAutomation({ call: api, aiReady, listUrl: '/api/plates/imports?summary=1',
      onSnapshot: async body => {
        setImports(body.imports); setLiveWrites(body.plateWritesEnabled); setAutomation(body.automation || null);
        const review = automationReview.current;
        let fresh = body.imports.find(record => record.id === review.current?.id);
        if (fresh && !review.dirty && !review.busy && fresh.version >= review.current.version
          && (fresh.version !== review.current.version || fresh.status !== review.current.status || fresh.erpStatus !== review.current.erpStatus)) {
          if (fresh.summary) fresh = await readPlateRegister(fresh, api);
          const latest = automationReview.current;
          if (latest.dirty || latest.busy || latest.current?.id !== fresh.id || latest.current.version > fresh.version) return;
          sourceIdentities.current = new Map((fresh.rows || []).map(row => [row.rowId, matchSourceKey(row)]));
          setCurrent(fresh); setRows(fresh.rows || []);
        }
      },
      onStatus: result => setAutomationStatus(result.stage === 'scan'
        ? `Last Drive check: ${new Date(result.checkedAt || Date.now()).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} · ${result.added || 0} new files${result.skippedLarge ? ` · ${result.skippedLarge} over 15 MB skipped` : ''}.`
        : result.status === 'completed' ? 'Plate register processed. Extracted rows are ready for review.' : result.message || ''),
      onError: error => setAutomationStatus(`Automatic plate processing: ${error.message}`),
    });
  }, [automaticFolder, driveReady, aiReady]);
  const isAdmin = Boolean(session?.admin);
  function navigate(view) { router.push(`/plates?view=${view}`, { scroll: false }); }
  function showMenu(label) { return label.toLowerCase().includes(menuSearch.trim().toLowerCase()); }
  async function signOut() { await api('/api/erp/auth/logout', { method: 'POST' }); router.replace('/'); router.refresh(); }

  function askConfirmation(text) { return new Promise(resolve => setConfirmation({ text, resolve })); }
  async function open(record) {
    if (dirty && !await askConfirmation('Unsaved corrections will be lost. Continue?')) return;
    if (record.summary) {
      setBusy('Loading register...');
      try { record = await readPlateRegister(record, api); }
      catch (error) { setError(error.message); return; }
      finally { setBusy(''); }
    }
    activeRegisterId.current = record.id; sourceIdentities.current = new Map((record.rows || []).map(row => [row.rowId, matchSourceKey(row)])); manualMatches.current.clear(); setMatchSelections(Object.fromEntries((record.rows || []).flatMap(row => { const cached = matchCache.current.get(matchSourceKey(row)); return cached ? [[row.rowId, cached.selection]] : []; }))); setMatchErrors({}); setMatchLoading({});
    setCurrent(record); setRows((record.rows || []).map(row => { const cached = matchCache.current.get(matchSourceKey(row)); return !plateRowApproved(record, row) && !row.cardKey && cached?.selection?.autoSelected ? { ...row, cardKey: cached.selection.cardKey, itemKey: cached.selection.itemKey, reviewed: false } : row; })); setMatches(Object.fromEntries((record.rows || []).flatMap(row => { const cached = matchCache.current.get(matchSourceKey(row)); return cached ? [[row.rowId, cached.candidates]] : []; }))); setDirty(false); setActivePage(1); setSelectedPointId(null); setError(''); setMessage(''); setReviewIssues([]);
    if (record.status === 'review' && view !== 'saved') void loadMatches((record.rows || []).filter(row => !plateRowApproved(record, row)), record.id);
  }
  function accept(record) {
    setImports(previous => [record, ...previous.filter(item => item.id !== record.id)]);
    setDirty(false);
    if (savedInErp(record) && view === 'registers') {
      activeRegisterId.current = null; setCurrent(null); setRows([]); setSelectedPointId(null); setMatches({});
      return;
    }
    if (record.id !== current?.id || record.rows?.some(row => row.rowId === selectedPointId && plateRowDone(record, row))) setSelectedPointId(null);
    activeRegisterId.current = record.id; sourceIdentities.current = new Map((record.rows || []).map(row => [row.rowId, matchSourceKey(row)])); setCurrent(record); setRows(record.rows || []);
    if (record.status === 'review' && view !== 'saved') void loadMatches((record.rows || []).filter(row => !plateRowApproved(record, row)), record.id);
  }
  async function closeRegister() {
    if (dirty && !await askConfirmation('Unsaved corrections will be lost. Continue?')) return;
    activeRegisterId.current = null; setCurrent(null); setRows([]); setMatches({}); setSelectedPointId(null); setDirty(false);
  }
  function openPoint(row) { setSelectedPointId(row.rowId); setActivePage(row.page); }
  async function refreshRegisters() {
    const body = await api('/api/plates/imports?summary=1');
    setImports(body.imports); setLiveWrites(body.plateWritesEnabled); setAutomation(body.automation || null);
    if (current && !dirty) {
      const refreshed = body.imports.find(record => record.id === current.id);
      if (refreshed) {
        const detail = await readPlateRegister(refreshed, api);
        const latest = automationReview.current;
        if (!latest.dirty && latest.current?.id === detail.id && latest.current.version <= detail.version) accept(detail);
      }
    }
  }
  async function fetchAndProcess() {
    const scan = await api('/api/plates/automation', post({ stage: 'scan', retryDownloads: true }));
    if (scan.status === 'no_folder') throw new Error('Set your plate register folder in Connections & settings first.');
    let extracted = 0;
    try {
      while (true) {
        const result = await api('/api/plates/automation', post({ stage: 'process' }));
        await refreshRegisters();
        if (result.status === 'completed') {
          if (!result.duplicate) extracted++;
          setAutomationStatus(`${scan.added || 0} new files fetched · ${extracted} registers extracted.`);
          continue;
        }
        setMessage(result.status === 'paused' ? result.message
          : result.status === 'busy' || scan.status === 'busy' ? 'Fetching and extraction are already running. The register list will update automatically.'
            : `${scan.added || 0} new file${scan.added === 1 ? '' : 's'} fetched. ${extracted} register${extracted === 1 ? '' : 's'} extracted. No files waiting to process.`);
        break;
      }
    } finally { await refreshRegisters().catch(() => {}); }
  }
  async function run(label, fn) {
    setBusy(label); setError(''); setMessage(''); setReviewIssues([]);
    try { await fn(); } catch (error) {
      setError(error.message);
      if (Array.isArray(error.issues)) {
        setReviewIssues(error.issues);
      }
    } finally { setBusy(''); }
  }
  function edit(rowId, key, value) {
    setReviewIssues([]); setError('');
    const sourceRow = rows.find(row => row.rowId === rowId);
    if (sourceRow) sourceIdentities.current.set(rowId, matchSourceKey({ ...sourceRow, [key]: value }));
    if (['cardKey', 'itemKey'].includes(key)) manualMatches.current.add(rowId);
    if (['jobNumber', 'jobDescription', 'component'].includes(key)) manualMatches.current.delete(rowId);
    setRows(previous => previous.map(row => row.rowId === rowId ? { ...row, [key]: value, ...(!['reviewed', 'reviewNote', 'included'].includes(key) ? { reviewed: false } : {}), ...(['jobNumber', 'jobDescription', 'component'].includes(key) ? { cardKey: '', itemKey: '' } : {}) } : row));
    if (['jobNumber', 'jobDescription', 'component'].includes(key)) {
      setMatches(previous => ({ ...previous, [rowId]: [] }));
      setMatchSelections(previous => ({ ...previous, [rowId]: null }));
    }
    setDirty(true);
  }
  async function review(approve, rowIds) {
    const selectedRows = rowIds ? rows.filter(row => rowIds.includes(row.rowId)) : rows;
    if (approve) {
      const issues = plateApprovalIssues(selectedRows.filter(row => !plateRowApproved(current, row)), { confirmed: true }).map(issue => ({ ...issue, point: rows.findIndex(row => row.rowId === issue.rowId) + 1 }));
      if (issues.length) throw Object.assign(new Error(`Nothing submitted. Complete missing details for ${issues.length} point${issues.length === 1 ? '' : 's'}.`), { issues });
      const output = selectedRows.filter(row => row.included && row.action !== 'cancelled');
      const total = output.reduce((sum, row) => sum + (row.writtenPlates ?? row.sets * row.colours), 0);
      const action = liveWrites ? `Submit ${total} plates across ${output.length} items to ERP?` : `Confirm ${total} plates across ${output.length} items? ERP submission is currently off.`;
      const selected = selectedRows.map(row => `Row ${rows.findIndex(item => item.rowId === row.rowId) + 1} · ${row.component || 'Component'}`).join('\n');
      const confirmed = await askConfirmation(`${action}\n\n${selected}\n\nCancelled and excluded rows will not add plates.`);
      if (!confirmed) return;
    }
    if (!approve || selectedRows.some(row => !plateRowApproved(current, row))) {
      const body = await api(`/api/plates/imports/${current.id}/review`, post({ version: current.version, rows: rows.map(row => plateRowApproved(current, row) ? current.rows.find(original => original.rowId === row.rowId) : row), approve, confirmed: approve, rowIds }));
      accept(body.import);
    }
    if (approve && liveWrites) {
      const saved = await api(`/api/plates/imports/${current.id}/save`, post({ rowIds }));
      accept(saved.import);
      setMessage(saved.import.erpStatus === 'saved' ? 'Register saved in ERP and moved to Saved registers. Cancelled rows were excluded.' : `${saved.savedCount}/${saved.total} selected items saved. Remaining rows stay in Pending. Check any failed results before retrying.`);
    } else setMessage(approve ? 'Register confirmed. ERP submission is off in Connections.' : 'Corrections saved.');
  }
  function closePopup(confirmed = false) {
    confirmation?.resolve(confirmed); setConfirmation(null); setError(''); setMessage(''); setReviewIssues([]);
  }
  const popupVisible = Boolean(confirmation || error || message);
  useEffect(() => {
    if (popupVisible && popupRef.current && !popupRef.current.open) popupRef.current.showModal();
  }, [popupVisible]);
  const pendingRegisters = imports.filter(record => !savedInErp(record));
  const savedRegisters = imports.filter(record => plateVisibleRows(record, 'saved').length > 0);
  const registerView = view === 'registers' || view === 'saved';
  const visibleRegisters = view === 'saved' ? savedRegisters : pendingRegisters;
  const visibleCurrent = registerView && current && (view === 'saved' ? plateVisibleRows(current, 'saved').length > 0 : !savedInErp(current));
  const shownRows = rows.filter(row => view === 'saved' ? plateRowDone(current, row) : !plateRowDone(current, row));
  const selectedPoint = shownRows.find(row => row.rowId === selectedPointId) || null;
  const selectedPointIndex = selectedPoint ? rows.findIndex(row => row.rowId === selectedPoint.rowId) : -1;
  const selectedVisibleIndex = shownRows.findIndex(row => row.rowId === selectedPointId);
  const selectedMatchKey = selectedPoint ? matchSourceKey(selectedPoint) : '';
  useEffect(() => {
    if (!selectedPoint || view === 'saved' || current?.status !== 'review' || plateRowApproved(current, selectedPoint)) return;
    const timer = setTimeout(() => { void loadMatches([selectedPoint], current.id); }, 500);
    return () => clearTimeout(timer);
  }, [selectedMatchKey, selectedPoint, current, view, loadMatches]);
  useEffect(() => {
    if (current?.status !== 'review' || view === 'saved') return;
    const waiting = rows.filter(row => matchSelections[row.rowId]?.aiStatus === 'running' && !matchErrors[row.rowId]);
    if (!waiting.length) return;
    const timer = setTimeout(() => { void loadMatches(waiting, current.id); }, 2500);
    return () => clearTimeout(timer);
  }, [rows, matchSelections, matchErrors, current?.id, current?.status, view, loadMatches]);
  const submissionRows = selectedPoint ? [selectedPoint] : shownRows;
  const matchingInProgress = submissionRows.some(row => row.included && row.action !== 'cancelled' && !(manualMatches.current.has(row.rowId) && row.cardKey && row.itemKey) && (matchLoading[row.rowId] || matchSelections[row.rowId]?.aiStatus === 'running'));
  const failedMatches = shownRows.filter(row => row.included && row.action !== 'cancelled' && (!row.cardKey || !row.itemKey) && matchSelections[row.rowId]?.aiStatus === 'failed');
  const locked = view === 'saved' || current?.status !== 'review' || selectedPoint && plateRowApproved(current, selectedPoint);
  const outputRows = shownRows.filter(row => row.included && row.action !== 'cancelled');
  const missingQuantities = outputRows.filter(row => row.writtenPlates == null && !(row.sets && row.colours)).length;
  const saveTotal = outputRows.reduce((sum, row) => sum + (row.writtenPlates ?? (row.sets && row.colours ? row.sets * row.colours : 0)), 0);
  return <div className="shell plate-app-shell">
    <aside className="app-sidebar" aria-label="Plate workspace sidebar">
      <div className="sidebar-brand"><Image className="brand-mark" src="/paras-offset-logo.png" alt="Paras Offset" width={250} height={281} priority /><span><b>Paras Offset</b><small>Plate department</small></span></div>
      <button className="sidebar-workspace-card" type="button" onClick={() => router.push('/choose-mode')} aria-label="Change workspace"><span className="sidebar-workspace-icon"><SidebarIcon name="briefcase" /></span><span><strong>Plate Processing</strong><small>ERP workspace</small></span><SidebarIcon name="chevron" /></button>
      <label className="sidebar-menu-search"><SidebarIcon name="search" /><input value={menuSearch} onChange={event => setMenuSearch(event.target.value)} placeholder="Search menu" aria-label="Search menu" /></label>
      <nav className="sidebar-nav" aria-label="Plate workspace navigation">
        <p>Workspace</p>
        {showMenu('Pending registers') && <button className={view === 'registers' ? 'active' : ''} aria-current={view === 'registers' ? 'page' : undefined} onClick={() => navigate('registers')}><span className="nav-icon"><SidebarIcon name="document" /></span><span>Pending registers</span><b>{pendingRegisters.length}</b></button>}
        {showMenu('Saved registers') && <button className={view === 'saved' ? 'active' : ''} aria-current={view === 'saved' ? 'page' : undefined} onClick={() => navigate('saved')}><span className="nav-icon"><SidebarIcon name="document" /></span><span>Saved registers</span><b>{savedRegisters.length}</b></button>}
        {showMenu('Daily totals') && <button className={view === 'tally' ? 'active' : ''} aria-current={view === 'tally' ? 'page' : undefined} onClick={() => navigate('tally')}><span className="nav-icon"><SidebarIcon name="mapping" /></span><span>Daily totals</span></button>}
        <p>Manage</p>
        {showMenu('Connections & settings') && <button className={view === 'connections' ? 'active' : ''} aria-current={view === 'connections' ? 'page' : undefined} onClick={() => navigate('connections')}><span className="nav-icon"><SidebarIcon name="settings" /></span><span>Connections & settings</span></button>}
        {isAdmin && showMenu('User access') && <button onClick={() => router.push('/admin/access')}><span className="nav-icon"><SidebarIcon name="briefcase" /></span><span>User access</span></button>}
      </nav>
      <div className="sidebar-bottom"><button className="sidebar-switch" onClick={() => router.push('/choose-mode')}><SidebarIcon name="switch" /><span>Switch mode</span><SidebarIcon name="chevron" /></button>
        <div className="sidebar-connection"><i className="connected" />ERP connected</div>
        <div className="sidebar-user"><span className="user-avatar">{isAdmin ? 'A' : 'P'}</span><span><b>{session?.user?.displayName || (isAdmin ? 'Workspace admin' : 'Plate user')}</b><small>{isAdmin ? 'Administrator' : 'ERP user'}</small></span></div>
        <button className="sidebar-signout" disabled={Boolean(busy)} onClick={() => run('Signing out…', signOut)}><SidebarIcon name="logout" />Sign out</button>
      </div>
    </aside>
    <div className="workspace-shell"><main className="plate-workspace">
    {view === 'connections' && <PlateConnections configured={configured} isAdmin={isAdmin} call={api} onChanged={refreshConnections} automation={automation} onAutomationChanged={refreshRegisters} />}
    <div hidden={view !== 'registers' || Boolean(visibleCurrent)}>
    <header className="plate-header"><div><p className="section-kicker">PARAS OFFSET · PLATE DEPARTMENT</p><h1>Plate Processing</h1><p>Read a register, match the ERP items and confirm once to submit.</p></div><Link className="btn secondary" href="/choose-mode">Switch mode</Link></header>
    <section className="plate-panel"><h2>Fetch plate registers</h2><p>Fetch new PDFs and register images (JPG, PNG or WebP) from your saved Drive folder and extract them for review.</p>
      <button className="btn" disabled={Boolean(busy) || !automaticFolder || !driveReady} onClick={() => run('Fetching and processing plate registers…', fetchAndProcess)}>{busy === 'Fetching and processing plate registers…' ? 'Fetching & processing…' : 'Fetch & process'}</button>
      <p className="help">{automaticFolder ? 'Your saved folder is also checked automatically every 5 minutes.' : 'Set your plate register folder in Connections & settings to get started.'} <Link className="text-action" href="/plates?view=connections">Connections & settings</Link></p>
    </section>
    <div className="plate-notice">Approved plate submissions save one batch per component and mark its selected ERP item sent to printing when needed. Cancelled rows are excluded. {liveWrites ? 'ERP live submission is enabled.' : 'ERP live submission is off; set PLATE_ERP_WRITE_MODE=live to enable it.'}</div>
    {!aiReady && <div className="plate-notice" role="status">{!configured ? 'Checking AI connection…' : !configured.ai?.enabled ? 'AI extraction is disconnected. Connect OpenAI or Claude and choose a model in Connections.' : 'Choose an extraction model in Connections.'} <button className="btn secondary compact-btn" onClick={() => navigate('connections')}>Open Connections</button></div>}
    </div>
    {view === 'registers' && automaticFolder && <div className="plate-notice" role="status"><b>Automatic Drive extraction</b><p>Watching your saved plate register folder every 5 minutes. {automation?.queued || 0} files waiting. {aiReady ? 'New files extract automatically.' : 'Extraction is paused until an AI model is connected.'}</p><p>{automation?.backgroundEnabled ? 'Background scheduler is enabled; it also needs the scheduled workflow on your deployed app.' : 'Automatic checks run while this workspace is open.'}</p>{automationStatus && <p>{automationStatus}</p>}{automation?.failures?.map(file => <p key={file._id}>{file.name}: {file.error} Check Drive access, then use Fetch & process to retry this download.</p>)}</div>}
    <section className="plate-panel" hidden={view !== 'tally'}><h2>Daily ERP plate total</h2><div className="plate-upload"><label>Batch date<input type="date" value={tallyDate} onChange={event => { setTallyDate(event.target.value); setDailyTotal(null); }} /></label><button className="btn secondary" disabled={Boolean(busy) || !tallyDate} onClick={() => run('Reading daily plate batches…', async () => { setDailyTotal(await api(`/api/plates/tally?date=${encodeURIComponent(tallyDate)}`)); })}>Read daily total</button></div>{dailyTotal && <p>{dailyTotal.date}: <b>{dailyTotal.totalPlates} plates</b> across {dailyTotal.batchCount} ERP batches.</p>}</section>

    <div hidden={!registerView}>
    {!visibleCurrent && <section className="plate-panel plate-register-list">
      <div className="plate-list-heading"><div><p className="section-kicker">{view === 'saved' ? 'ERP HISTORY' : 'REVIEW QUEUE'}</p><h2>{view === 'saved' ? 'Saved registers' : 'Pending registers'}</h2><p>{view === 'saved' ? 'Registers successfully published to ERP. Open one to view its points and batch receipts.' : 'Open a register to review its points before publishing to ERP.'}</p></div><button className="btn secondary" disabled={Boolean(busy)} onClick={() => run('Refreshing…', refreshRegisters)}>Refresh status</button></div>
      <div className="plate-registers">{visibleRegisters.map(record => <button key={record.id} disabled={Boolean(busy)} onClick={() => open(record)}>
        <span className="plate-register-icon"><SidebarIcon name="document" /></span><span className="plate-register-copy"><b>{record.name}</b><span>{plateVisibleRows(record, view).length} points · {view === 'saved' ? 'Saved in ERP' : (record.erpStatus || record.status).replaceAll('_', ' ')}</span>{savedInErp(record) && record.erpUpdatedAt && <small>Published {new Date(record.erpUpdatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</small>}</span><span className="plate-register-arrow">→</span>
      </button>)}</div>
      {!visibleRegisters.length && <div className="plate-empty"><h3>{view === 'saved' ? 'No saved registers yet' : 'No pending registers'}</h3><p>{view === 'saved' ? 'Successfully published registers will appear here.' : 'Use Fetch & process to get new plate registers from your saved folder.'}</p></div>}
    </section>}
    {visibleCurrent && <>
      <div className="plate-sticky-nav"><div className="plate-breadcrumb"><button className="text-action" disabled={Boolean(busy)} onClick={closeRegister}>← {view === 'saved' ? 'Saved registers' : 'Pending registers'}</button><span>/</span><span>{current.name}</span></div>{selectedPoint && <div className="plate-point-toolbar"><button className="btn secondary" onClick={() => setSelectedPointId(null)}>← All points</button><span>Row {selectedPointIndex + 1} · {selectedVisibleIndex + 1} of {shownRows.length} {view === 'saved' ? 'saved' : 'pending'}</span><div><button className="btn secondary" disabled={Boolean(busy) || selectedVisibleIndex <= 0} onClick={() => openPoint(shownRows[selectedVisibleIndex - 1])}>Previous</button><button className="btn secondary" disabled={Boolean(busy) || selectedVisibleIndex >= shownRows.length - 1} onClick={() => openPoint(shownRows[selectedVisibleIndex + 1])}>Next</button></div></div>}</div>
      <div className="plate-review-heading"><div><h2>{current.name}</h2><p>{shownRows.length} {view === 'saved' ? 'saved' : 'pending'} {shownRows.length === 1 ? 'row' : 'rows'} · {saveTotal} plates {view === 'saved' ? 'saved' : 'to submit'} (cancelled excluded){missingQuantities ? ` · ${missingQuantities} ${missingQuantities === 1 ? 'quantity missing' : 'quantities missing'}` : ''}{dirty ? ' · Unsaved corrections' : ''}</p></div><div className="plate-register-actions"><button className="btn secondary" disabled={Boolean(busy)} onClick={() => run('Refreshing…', refreshRegisters)}>Refresh status</button>{['uploaded', 'extraction_failed'].includes(current.status) && <button className="btn" disabled={Boolean(busy) || !aiReady} onClick={() => run('AI is reading the register…', async () => { const body = await api(`/api/plates/imports/${current.id}/extract`, { method: 'POST' }); accept(body.import); })}>{current.status === 'extraction_failed' ? 'Retry AI extraction' : 'Extract with AI'}</button>}</div></div>
      {current.error && <p className="login-error">{current.error}</p>}
      {current.status === 'extracting' && <p>Extraction is in progress. Refresh status to see the result.</p>}
      {current.status === 'approved' && <p className="plate-success">Approved by {current.approvedBy?.displayName || current.approvedBy?.phone} on {new Date(current.approvedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. ERP: {(current.erpStatus || 'pending').replaceAll('_', ' ')}.</p>}
      {!selectedPoint && <section className="plate-panel plate-points-panel">
        <div className="plate-list-heading"><div><h2>Register points</h2><p>Select a point to view its original page, extracted fields and ERP match.</p></div><span className="plate-count">{shownRows.length} points</span></div>
        <div className="plate-points">{shownRows.map(row => {
          const index = rows.findIndex(item => item.rowId === row.rowId);
          const result = current.erpResults?.find(result => result.rowId === row.rowId);
          const matchedCard = matches[row.rowId]?.find(card => card.cardKey === row.cardKey) || current.verified?.find(item => item.rowId === row.rowId)?.candidate;
          const matchedItem = matchedCard?.items.find(item => item.key === row.itemKey);
          const quantity = row.writtenPlates ?? (row.sets && row.colours ? row.sets * row.colours : null);
          const ready = plateApprovalIssues([row], { confirmed: true }).length === 0;
          const status = result?.status === 'saved' ? 'Saved in ERP' : result?.status === 'unknown' ? 'Verify ERP result' : result?.status === 'failed' ? 'Save failed' : !row.included ? 'Excluded' : row.action === 'cancelled' ? 'Cancelled' : matchLoading[row.rowId] || matchSelections[row.rowId]?.aiStatus === 'running' ? 'Matching…' : !row.cardKey || !row.itemKey ? 'Match pending' : ready ? 'Ready to submit' : 'Missing details';
          return <button className="plate-point" key={row.rowId} disabled={Boolean(busy)} onClick={() => openPoint(row)}>
            <span className="plate-point-number">{index + 1}</span><span className="plate-point-copy"><b>Job {row.jobNumber || 'Unclear'} · {row.component || 'Component needs review'}</b><span>{row.jobDescription || 'Description needs review'}</span><small>Page {row.page} · {row.action === 'cancelled' ? 'Cancelled · excluded' : matchedItem ? `ERP: JC ${matchedCard.jobCardNumber} · ${matchedItem.name}` : 'ERP match pending'}</small></span><span className="plate-point-meta"><strong>{row.action === 'cancelled' ? 'Excluded' : `${quantity ?? '—'} plates`}</strong><small className={result?.status === 'saved' ? 'saved' : ''}>{status}</small></span><span className="plate-register-arrow">→</span>
          </button>;
        })}</div>
        {!shownRows.length && <div className="plate-empty"><p>{current.status === 'extracting' ? 'AI extraction is reading the register.' : 'Extract this register with AI to see its points.'}</p></div>}
      </section>}
      {selectedPoint && <>

      <div className="plate-review-layout"><aside className="plate-source"><a href={`/api/plates/imports/${current.id}/source`} target="_blank" rel="noreferrer">Open original register ↗</a>{current.mimeType === 'application/pdf' ? <iframe key={`${current.id}:${activePage}`} title="Original plate register" src={`/api/plates/imports/${current.id}/source#page=${activePage}`} /> : <Image src={`/api/plates/imports/${current.id}/source`} alt="Original handwritten plate register" width={1000} height={1500} unoptimized />}</aside>
      <div className="plate-rows">{[selectedPoint].map(row => {
        const index = selectedPointIndex;
        const candidates = matches[row.rowId] || current.verified?.find(item => item.rowId === row.rowId)?.candidate && [current.verified.find(item => item.rowId === row.rowId).candidate] || [];
        const selected = candidates.find(candidate => candidate.cardKey === row.cardKey), validation = plateValidation(row, selected, { verifyMatch: Boolean(selected), confirmed: true });
        return <article key={row.rowId} className={`plate-panel plate-row ${row.included ? '' : 'excluded'}`}>
          <div className="plate-row-title"><h3>{index + 1}. {row.component || 'Unclear component'} · Page {row.page}</h3><button className="btn secondary" onClick={() => setActivePage(row.page)}>View page</button></div>
          <label><input type="checkbox" checked={row.included} disabled={locked || Boolean(busy)} onChange={event => edit(row.rowId, 'included', event.target.checked)} /> Include in submission</label>
          <fieldset disabled={locked || Boolean(busy)}><div className="plate-field-grid">{editableFields.map(([key, label]) => <label key={key}>{label}<input type={numericFields.has(key) ? 'number' : 'text'} min={numericFields.has(key) ? 1 : undefined} step={numericFields.has(key) ? 1 : undefined} placeholder={key === 'workDate' ? 'DD-MM-YYYY / DD/MM/YYYY / YYYY-MM-DD' : undefined} aria-describedby={key === 'workDate' ? `plate-date-help-${row.rowId}` : undefined} value={(key === 'writtenPlates' ? row.writtenPlates ?? (row.sets && row.colours ? row.sets * row.colours : null) : row[key]) ?? ''} onChange={event => edit(row.rowId, key, event.target.value === '' ? null : numericFields.has(key) ? Number(event.target.value) : event.target.value)} />{key === 'workDate' && <small id={`plate-date-help-${row.rowId}`}>Use 05-07-2026, 05/07/2026 or 2026-07-05 for 5 July 2026, or select from the calendar.</small>}</label>)}
            <label>Choose register date from calendar<input type="date" min="2000-01-01" max="2100-12-31" value={calendarDate(row.workDate)} onChange={event => edit(row.rowId, 'workDate', event.target.value || null)} /><small>Selecting a date updates the Register date field above.</small></label>
            <label>Plate entry type<select value={row.action} onChange={event => edit(row.rowId, 'action', event.target.value)}><option value="made">Made</option><option value="remade">Remade</option><option value="cancelled">Cancelled</option><option value="unclear">Needs confirmation</option></select></label></div>
          <details><summary>Sets / colours (optional)</summary><div className="plate-field-grid">{[['sets', 'Sets'], ['colours', 'Colours']].map(([key, label]) => <label key={key}>{label}<input type="number" min={1} step={1} value={row[key] ?? ''} onChange={event => { edit(row.rowId, key, event.target.value === '' ? null : Number(event.target.value)); edit(row.rowId, 'writtenPlates', null); }} /></label>)}</div></details>
          <p><b>{row.action === 'cancelled' ? 'Cancelled · excluded from plate additions' : `${view === 'saved' ? 'Saved plates' : 'Plates to submit'}: ${row.writtenPlates ?? validation.calculatedPlates ?? 'Enter plate quantity'}`}</b></p>
          {row.action !== 'cancelled' && <div className="plate-auto-match">
            {matchLoading[row.rowId] && <p role="status">Finding the ERP job and item automatically…</p>}
            <h4>{selected && row.itemKey ? 'Selected ERP match' : matchSelections[row.rowId]?.method === 'ai' ? 'AI suggested ERP match' : 'Suggested ERP match'}</h4>
            {selected ? <><strong>{selected.items.find(item => item.key === row.itemKey)?.name || 'Choose an item'}</strong><p>Job Card {selected.jobCardNumber} · {selected.financialYear}</p></> : <p>{matchSelections[row.rowId]?.reason || 'Matching starts automatically when you open the register.'}</p>}
            {matchSelections[row.rowId] && <p className="help">{matchSelections[row.rowId].autoSelected ? 'Automatically selected · ' : matchSelections[row.rowId].aiStatus === 'running' ? 'AI matching in progress · ' : 'Check suggestion · '}{matchSelections[row.rowId].confidence}% {matchSelections[row.rowId].method === 'ai' ? 'AI confidence' : 'text match'} · {matchSelections[row.rowId].reason}</p>}
            {matchSelections[row.rowId]?.aiStatus === 'failed' && <><p className="help">Retry sends a new AI request using the current provider and token budget.</p><button className="btn secondary compact-btn" disabled={Boolean(matchLoading[row.rowId])} onClick={() => { void loadMatches([row], current.id, true); }}>Retry AI suggestion</button></>}
            {!row.itemKey && matchSelections[row.rowId]?.itemKey && <button className="btn secondary compact-btn" onClick={() => { edit(row.rowId, 'cardKey', matchSelections[row.rowId].cardKey); edit(row.rowId, 'itemKey', matchSelections[row.rowId].itemKey); }}>Use suggested match</button>}
            {!row.cardKey || !row.itemKey ? <p className="help">No complete ERP match selected yet. Wait for matching, use a verified suggestion, or choose the Job Card and item below.</p> : null}
            <details open={!row.cardKey || !row.itemKey || matchSelections[row.rowId]?.aiStatus === 'failed' || Boolean(matchErrors[row.rowId])}><summary>Change ERP job / item</summary>
          <div><label htmlFor={`plate-job-card-${row.rowId}`}>ERP Job Card</label><PlateJobCardSelect key={`${current.id}:${row.rowId}:${matchSourceKey(row)}`} id={`plate-job-card-${row.rowId}`} value={row.cardKey} candidates={candidates} onSelect={card => {
            setMatches(previous => ({ ...previous, [row.rowId]: [...new Map([...(previous[row.rowId] || []), card].map(candidate => [candidate.cardKey, candidate])).values()] }));
            edit(row.rowId, 'cardKey', card.cardKey); edit(row.rowId, 'itemKey', '');
          }} /></div>
          <label>ERP item<select value={selected ? row.itemKey : ''} onChange={event => edit(row.rowId, 'itemKey', event.target.value)}><option value="">Select item</option>{selected?.items.map(item => <option key={item.key} value={item.key}>{item.name} · FMS Job {item.jobNumber || '—'} · {Math.round(item.score * 100)}% description match</option>)}</select></label>
            <button className="btn secondary compact-btn" disabled={Boolean(matchLoading[row.rowId])} onClick={() => { matchCache.current.delete(matchSourceKey(row)); void loadMatches([row], current.id); }}>Refresh suggestion</button>
            </details>
          </div>}
          <label>Note (optional)<textarea value={row.reviewNote} onChange={event => edit(row.rowId, 'reviewNote', event.target.value)} placeholder="Add a note if needed…" /></label></fieldset>
          {validation.structural && <p className="plate-notice">Complete the missing quantity, date or ERP match above.</p>}
          {validation.pendingIssues.length > 0 && <ul className="plate-issues">{validation.pendingIssues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
          <details><summary>Original transcription and AI uncertainties</summary><p className="plate-raw">{row.rawText}</p>{row.uncertainties.map((issue, index) => <p key={index}>{issue}</p>)}</details>
        </article>;
      })}</div></div>
      </>}
      {((current.status === 'approved' && view !== 'saved') || (view === 'saved' && selectedPoint)) && <section className="plate-panel"><h2>{view === 'saved' || savedInErp(current) ? 'ERP batch receipt' : 'ERP plate submission'}</h2>{view !== 'saved' && !savedInErp(current) && <p>Save {saveTotal} plates across {outputRows.length} components. Each batch updates the selected ERP item sent-to-printing status if it is not already dated. Written plate quantities take priority after review; otherwise sets × colours is used.</p>}
        {current.erpResults?.filter(result => result.rowId === selectedPointId).map(result => <p key={result.rowId}><b>{rows.find(row => row.rowId === result.rowId)?.component || 'Component'}: {result.status}</b>{result.batchId ? ` · ERP batch #${result.batchId}` : ''}{result.message ? ` · ${result.message}` : ''}</p>)}
      </section>}
      {view !== 'saved' && (current.status === 'review' || current.status === 'approved') && <footer className="plate-review-actions"><p>{busy ? busy : matchingInProgress ? 'ERP matching is in progress…' : selectedPoint ? 'Submit only this row. Other rows remain pending.' : 'Submit all remaining rows, or open one row to submit it individually.'}</p>{failedMatches.length > 0 && <button className="btn secondary" disabled={Boolean(busy) || matchingInProgress} onClick={() => { void loadMatches(failedMatches, current.id, true); }}>Retry AI for {failedMatches.length} unmatched points</button>}<button className="btn secondary" disabled={Boolean(busy) || current.status !== 'review'} onClick={() => run('Saving corrections…', () => review(false))}>Save corrections</button><button className="btn" disabled={Boolean(busy) || matchingInProgress || !submissionRows.length} onClick={() => run('Confirming register and submitting…', () => review(true, submissionRows.map(row => row.rowId)))}>{liveWrites ? selectedPoint ? 'Confirm & submit this row' : 'Confirm & submit all pending' : 'Confirm selected rows'}</button></footer>}
    </>}
  </div></main></div>
    {popupVisible && <dialog ref={popupRef} className="plate-popup" aria-labelledby="plate-popup-title" aria-modal="true" onCancel={event => { event.preventDefault(); closePopup(); }}>
      <div className="plate-popup-head"><h2 id="plate-popup-title">{confirmation ? 'Confirm submission' : error ? 'Please check these details' : 'Done'}</h2><button className="btn secondary" onClick={() => closePopup()} aria-label="Close popup">✕</button></div>
      <div className="plate-popup-body"><p className="plate-popup-copy">{confirmation?.text || error || message}</p>
        {!confirmation && error && reviewIssues.length > 0 && <ul>{reviewIssues.map(issue => <li key={issue.rowId}><button className="text-action" onClick={() => { const row = rows.find(row => row.rowId === issue.rowId); closePopup(); if (row) openPoint(row); }}>Row {issue.point} · {issue.component || 'Component'}</button>: {issue.issues.join(' ')}</li>)}</ul>}
        {!confirmation && error && /AI extraction is disconnected|Select an extraction model|API key|AI configuration|AI input tokens/i.test(error) && <button className="btn secondary" onClick={() => { closePopup(); navigate('connections'); }}>Open Connections</button>}
      </div>
      <div className="plate-popup-actions">{confirmation ? <><button className="btn secondary" onClick={() => closePopup()}>Cancel</button><button className="btn" autoFocus onClick={() => closePopup(true)}>Confirm submission</button></> : <><button className="btn" autoFocus onClick={() => closePopup()}>OK</button>{message && /saved/i.test(message) && <button className="btn secondary" onClick={() => { closePopup(); navigate('saved'); }}>View Saved registers</button>}</>}</div>
    </dialog>}
  </div>;
}
