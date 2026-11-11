// One batch at a time; schedule the next tick only after the previous settles.
// Database voucher claims remain authoritative across server processes.
export function startDispatchWorkerLoop({ run, enabled, intervalMs = 30_000, initialDelayMs = 5_000,
  schedule = setTimeout, cancel = clearTimeout, onError = () => {} }) {
  let stopped = false;
  let timer;
  const arm = delay => {
    if (stopped) return;
    timer = schedule(tick, delay);
    timer?.unref?.();
  };
  async function tick() {
    if (stopped) return;
    try {
      if (enabled()) await run();
    } catch (error) {
      onError(error);
    } finally {
      arm(intervalMs);
    }
  }
  arm(initialDelayMs);
  return { stop() { stopped = true; cancel(timer); } };
}
