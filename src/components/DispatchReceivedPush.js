"use client";

import { useEffect, useRef, useState } from 'react';
import { requestJson } from '@/lib/client-request.mjs';

export default function DispatchReceivedPush({ onProgress }) {
  const [preview, setPreview] = useState(null);
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [automation, setAutomation] = useState(null);
  const [automationBusy, setAutomationBusy] = useState(false);
  const [automationError, setAutomationError] = useState('');
  const [automationRefresh, setAutomationRefresh] = useState(0);
  const stop = useRef(false);
  const mounted = useRef(false);
  const working = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stop.current = true; };
  }, []);
  useEffect(() => {
    let active = true;
    async function loadAutomation() {
      try {
        const data = await requestJson('/api/dispatch/automation');
        if (active) { setAutomation(data); setAutomationError(''); }
      } catch (error) {
        if (active) setAutomationError(error.message);
      }
    }
    void loadAutomation();
    return () => {
      active = false;
    };
  }, [automationRefresh]);
  useEffect(() => {
    if (!automation?.enabled) return;
    let active = true, pending = false;
    const timer = setInterval(async () => {
      if (pending || (typeof document !== 'undefined' && document.hidden)) return;
      pending = true;
      try {
        const data = await requestJson('/api/dispatch/automation');
        if (active) { setAutomation(data); setAutomationError(''); }
      } catch (error) { if (active) setAutomationError(error.message); }
      finally { pending = false; }
    }, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [automation?.enabled]);
  async function toggleAutomation() {
    if (!automation || automationError || automationBusy) return;
    setAutomationBusy(true); setError('');
    try {
      const result = await requestJson('/api/dispatch/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !automation.enabled }) });
      if (mounted.current) setAutomation(current => ({ ...current, enabled: result.enabled }));
    } catch (error) { if (mounted.current) setError(error.message); }
    finally { if (mounted.current) setAutomationBusy(false); }
  }
  async function inspect() {
    if (working.current) return;
    working.current = true; setBusy(true); setError('');
    try {
      const data = await requestJson('/api/dispatch/received-push');
      if (mounted.current) { setPreview(data); setRun(data.run); }
    } catch (error) { if (mounted.current) setError(error.message); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }
  async function push() {
    if (working.current) return;
    working.current = true; stop.current = false; setBusy(true); setRunning(true); setError('');
    try {
      let current = run;
      if (!current || ['COMPLETED', 'STOPPED'].includes(current.status)) {
        const response = await requestJson('/api/dispatch/received-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'start' }) });
        current = response.run;
        if (mounted.current) setRun(current);
      }
      while (current?.status === 'RUNNING' && !stop.current && mounted.current) {
        const response = await requestJson('/api/dispatch/received-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'step', runId: current.runId }) });
        current = response.run;
        if (mounted.current) { setRun(current); onProgress?.(); }
      }
    } catch (error) {
      stop.current = true;
      if (mounted.current) setError(`${error.message} Refresh push status before resuming. An uncertain ERP write is never resent automatically.`);
    } finally {
      working.current = false;
      if (mounted.current) { setBusy(false); setRunning(false); }
    }
  }
  async function endRun() {
    if (working.current || !run?.canEnd) return;
    working.current = true; setBusy(true); setError('');
    try {
      const response = await requestJson('/api/dispatch/received-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'end', runId: run.runId }) });
      if (mounted.current) setRun(response.run);
    } catch (error) { if (mounted.current) setError(error.message); }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  }
  return <section className="dispatch-card dispatch-received-push" aria-labelledby="received-push-title">
    <div className="dispatch-card-head"><div><p>RECEIVED DATA → ERP</p><h2 id="received-push-title">Push clean received records</h2></div><button type="button" onClick={inspect} disabled={busy}>{busy && !running ? 'Checking…' : 'Check received data / refresh status'}</button></div>
    <p className="dispatch-progress-scope">Use stored data from 1 April 2026 onwards. Each voucher is rechecked before posting. Delivery notes run first, then invoices. Review cases and previous write attempts stay held.</p>
    <div className="dispatch-contract-note" aria-label="Automatic clean writes">
      <b>Automatic clean writes: {automationError ? 'status unavailable' : automation ? automation.enabled ? 'enabled' : 'off' : 'checking…'}</b>
      <p>When enabled, the background worker keeps matching and posting received records even after this page is closed. Complete imported items are authorized automatically. Missing details, conflicting allocations and uncertain previous writes stay held with their reasons.</p>
      {!automation && !automationError && <p role="status">Loading automatic posting settings…</p>}
      {automationError && <p role="alert">Could not load automatic posting settings: {automationError} <button type="button" onClick={() => setAutomationRefresh(value => value + 1)}>Retry automatic posting settings</button></p>}
      {automation && <>
      {automation.enabled && <p role="status" className={automation.worker?.active ? '' : 'dispatch-inline-error'}><strong>Background worker: {automation.worker?.active ? 'running' : 'not reporting'}</strong> · {automation.worker?.message || 'Waiting for the first worker heartbeat.'}{automation.worker?.heartbeatAt && <span> · Last heartbeat {new Date(automation.worker.heartbeatAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>}</p>}
      {!automation.writesEnabled && <p>Set DISPATCH_WRITE_ENABLED=true on the server to enable posting.</p>}
      {!automation.companyConfigured && <p>Configure the Tally company on the server before enabling automatic processing.</p>}
      <div className="dispatch-actions"><button type="button" onClick={toggleAutomation} disabled={Boolean(automationError) || automationBusy || (!automation.enabled && (!automation.writesEnabled || !automation.companyConfigured))}>{automationBusy ? 'Saving…' : automation.enabled ? 'Stop automatic clean writes' : 'Enable automatic clean writes'}</button></div>
      {Object.entries(automation.runs || {}).map(([lane, state]) => state && <p key={lane}>{lane === 'CURRENT' ? 'Current-day records' : 'Historical records'}: {state.status} · {state.processedVouchers} / {state.totalVouchers} vouchers checked · {state.totals.posted} item lines written · {state.totals.held} item lines held · {state.totals.errors} processing / verification errors</p>)}
      </>}
    </div>
    {error && <p role="alert" className="dispatch-error">{error}</p>}
    {preview && <>
      <p>{preview.vouchers.toLocaleString('en-IN')} candidate vouchers · {preview.deliveryNotes} delivery notes · {preview.invoices} invoices / other · {preview.candidates} item lines. These are candidates to recheck, not confirmed clean writes.</p>
      {!preview.writesEnabled && <p className="dispatch-contract-note">ERP posting is disabled on this server. The queue can be checked, but pushing requires the server write setting to be enabled.</p>}
      <div className="dispatch-actions">
        <button type="button" onClick={push} disabled={busy || !preview.writesEnabled || run?.status === 'BUSY' || (!preview.vouchers && run?.status !== 'RUNNING')}>{run?.status === 'RUNNING' ? 'Resume clean-record push' : 'Start clean-record push'}</button>
        {running && <button type="button" onClick={() => { stop.current = true; }}>Pause after current voucher</button>}
        {!running && run?.canEnd && <button type="button" onClick={endRun} disabled={busy}>End this run</button>}
      </div>
    </>}
    {run && <div className="dispatch-progress-meter" role="status">
      <div><b>{running ? 'Processing' : run.status === 'COMPLETED' ? 'Run finished' : run.status === 'STOPPED' ? 'Run ended' : run.status === 'BUSY' ? 'A voucher is processing / awaiting verification' : 'Run paused — ready to resume'}</b><span>{run.processedVouchers} / {run.totalVouchers} vouchers checked</span></div>
      <progress max={Math.max(1, run.totalVouchers)} value={run.processedVouchers} aria-label="Received vouchers checked in this push run" />
      <p>{run.totals.posted} newly written · {run.totals.alreadyRecorded} already recorded · {run.totals.held} held item lines · {run.totals.errors} processing / verification errors</p>
      {run.lastResult && <p>{run.lastResult.voucherTypeName} {run.lastResult.voucherNumber}: {run.lastResult.message}</p>}
    </div>}
    <p className="dispatch-progress-coverage">For a manual push, keep this page open; leaving stops new vouchers after the current request. Enabled automatic clean writes runs on the server independently of this page. Completed results are saved.</p>
  </section>;
}
