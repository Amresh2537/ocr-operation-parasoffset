import { startAutomaticDriveScan } from './automatic-drive-scan.mjs';

// Keep slow AI work independent of the five-minute Drive check. Never abort a
// paid call for navigation; cleanup only stops requesting additional work.
export function startPlateAutomation({ call, onSnapshot, onStatus, onError, aiReady, timers = {}, listUrl = '/api/plates/imports' }) {
  let stopped = false, processing = false, polling = false;
  const refresh = async () => {
    const snapshot = await call(listUrl, { cache: 'no-store' });
    if (!stopped) await onSnapshot(snapshot);
  };
  const process = async () => {
    if (stopped || processing || !aiReady) return;
    processing = true;
    try {
      while (!stopped) {
        const result = await call('/api/plates/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'process' }) });
        if (stopped) break;
        onStatus(result);
        await refresh();
        if (result.status !== 'completed') break;
      }
    } catch (error) { if (!stopped) { onError(error); await refresh().catch(() => {}); } }
    finally { processing = false; }
  };
  const stopScan = startAutomaticDriveScan(async signal => {
    const result = await call('/api/plates/automation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 'scan' }), signal });
    if (stopped) return;
    onStatus(result); await refresh(); void process();
  }, { ...timers, onError });
  const setIntervalFn = timers.setIntervalFn || setInterval, clearIntervalFn = timers.clearIntervalFn || clearInterval;
  const poll = setIntervalFn(async () => {
    if (stopped || polling) return;
    polling = true;
    try { await refresh(); void process(); } catch (error) { if (!stopped) onError(error); }
    finally { polling = false; }
  }, 5000);
  void process();
  return () => { stopped = true; stopScan(); clearIntervalFn(poll); };
}
