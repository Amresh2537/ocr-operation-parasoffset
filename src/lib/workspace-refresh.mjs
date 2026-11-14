// Share simultaneous read requests only while they are running. Mutations and
// cancellable reads keep their own lifetime; completed data is never cached.
export function createReadRequestDeduper(request) {
  const pending = new Map();
  return (url, options = {}) => {
    if ((options.method || 'GET').toUpperCase() !== 'GET' || options.signal) return request(url, options);
    const key = JSON.stringify([url, options.cache, options.timeoutMs]);
    if (pending.has(key)) return pending.get(key);
    const promise = Promise.resolve().then(() => request(url, options)).finally(() => {
      if (pending.get(key) === promise) pending.delete(key);
    });
    pending.set(key, promise);
    return promise;
  };
}

// Queue polls do not carry review rows, skills or completion history. Preserve
// those and avoid rerendering every screen when nothing actually changed.
export function mergeQueueSnapshot(current, snapshot) {
  const configured = { ...current.configured, ...snapshot.configured };
  if (snapshot.configured?.ai) {
    const connections = { ...current.configured?.ai?.connections };
    for (const [provider, connection] of Object.entries(snapshot.configured.ai.connections || {})) {
      connections[provider] = { ...connections[provider], ...connection };
    }
    configured.ai = { ...current.configured?.ai, ...snapshot.configured.ai, connections };
  }
  const next = { ...current, configured, files: snapshot.files, stats: snapshot.stats };
  for (const key of ['configured', 'files', 'stats']) {
    if (JSON.stringify(current[key]) === JSON.stringify(next[key])) next[key] = current[key];
  }
  return ['configured', 'files', 'stats'].every(key => next[key] === current[key]) ? current : next;
}

export function workspaceUrlForView(view, fullWorkspaceRequested = false) {
  // By group owns its paginated rows and must never inherit a historical read.
  if (view === 'by-group') return '/api/imports?entries=metadata';
  // Once a full workspace read starts, every tab shares that resource, including
  // while it is still in flight. Navigation must not abort/restart that read.
  if (fullWorkspaceRequested) return '/api/imports';
  // Documents renders extracted rows beneath the selected PDF, so it needs
  // the same full workspace response as ERP mapping and Save Report.
  if (['overview', 'connections', 'skills', 'learned-rules'].includes(view)) return '/api/imports?entries=none';
  return '/api/imports';
}

export function mergeWorkspaceSnapshot(current, snapshot, url) {
  // A metadata-only response must never empty an already loaded review/report.
  return { ...current, ...snapshot,
    entries: ['/api/imports?entries=none', '/api/imports?entries=metadata'].includes(url) ? current.entries : snapshot.entries,
  };
}

export function queueRowsChanged(previous, next) {
  const known = new Map(previous.map(file => [file.id, file]));
  return next.some(file => {
    const old = known.get(file.id);
    return (Number(file.entryCount || 0) !== Number(old?.entryCount || 0))
      || JSON.stringify(file.completedPages || []) !== JSON.stringify(old?.completedPages || [])
      || (old?.status === 'EXTRACTING' && file.status !== 'EXTRACTING');
  });
}

// The lightweight queue can render first, but must never delay a full result or
// overwrite newer data if it arrives after that result (or after a load error).
export async function loadWorkspaceWithSummary(read, onSummary, workspaceUrl = '/api/imports') {
  if (workspaceUrl === '/api/imports?entries=metadata') return read(workspaceUrl);
  let finished = false;
  void read('/api/imports?entries=queue').then(summary => {
    if (!finished) onSummary(summary);
  }).catch(() => {});
  try {
    return await read(workspaceUrl);
  } finally {
    finished = true;
  }
}
