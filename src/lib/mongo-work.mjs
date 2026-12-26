// Share the budget across requests (and development module reloads).
export function createWorkLimiter(limit) {
  let active = 0;
  const queue = [];
  const drain = () => {
    while (active < limit && queue.length) {
      const item = queue.shift();
      item.signal?.removeEventListener('abort', item.cancel);
      if (item.signal?.aborted) { item.reject(item.signal.reason); continue; }
      active++;
      Promise.resolve().then(item.work).then(item.resolve, item.reject).finally(() => { active--; drain(); });
    }
  };
  return (work, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const item = { work, signal, resolve, reject };
    item.cancel = () => { const index = queue.indexOf(item); if (index >= 0) queue.splice(index, 1); reject(signal.reason); };
    signal?.addEventListener('abort', item.cancel, { once: true });
    queue.push(item);
    drain();
  });
}

const budgets = globalThis.__parasMongoReadBudgets ||= {
  background: createWorkLimiter(2), interactive: createWorkLimiter(3),
};
// One export at a time leaves the interactive read slots and pool capacity
// available for Entries, filters and save-status checks, including hot reloads.
budgets.export ||= createWorkLimiter(1);
export function scheduleMongoRead(work, { priority = 'background', signal } = {}) {
  return budgets[priority](work, signal);
}

// Stop scheduling on failure, but drain active tasks before allowing a retry.
export async function runMongoSetup(tasks, concurrency = 2) {
  let next = 0;
  let failure;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (!failure && next < tasks.length) {
      const task = tasks[next++];
      try { await task(); } catch (error) { failure ||= error; }
    }
  }));
  if (failure) throw failure;
}
