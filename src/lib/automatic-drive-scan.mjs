export const DRIVE_SCAN_INTERVAL_MS = 5 * 60 * 1000;

// Queue refresh hands new PDFs to the existing automatic extraction worker.
export function startAutomaticDriveScan(scan, {
  setIntervalFn = setInterval, clearIntervalFn = clearInterval,
  onError = () => {}, runImmediately = true,
} = {}) {
  let running = false, stopped = false;
  const controller = new AbortController();
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try { await scan(controller.signal); }
    catch (error) { if (!stopped) onError(error); }
    finally { running = false; }
  };
  const timer = setIntervalFn(tick, DRIVE_SCAN_INTERVAL_MS);
  if (runImmediately) queueMicrotask(tick);
  return () => { stopped = true; controller.abort(); clearIntervalFn(timer); };
}
