export function createStepTimer(flow, id = "", sink = console.info, clock = () => performance.now()) {
  const started = clock();
  let last = started;
  const stages = [];
  const calls = [];
  return {
    async measure(step, action) {
      const begin = clock();
      try { return await action(); }
      finally { const call = { step, ms: Math.round(clock() - begin) }; calls.push(call); sink(JSON.stringify({ event: "pdf_workflow_call_timing", flow, id: String(id), ...call })); }
    },
    mark(step) {
      const current = clock();
      const stage = { step, ms: Math.round(current - last) };
      stages.push(stage);
      sink(JSON.stringify({ event: "pdf_workflow_timing", flow, id: String(id), ...stage }));
      last = current;
    },
    finish() {
      const current = clock();
      const totalMs = Math.round(current - started);
      sink(JSON.stringify({ event: "pdf_workflow_timing", flow, id: String(id), step: "total", ms: totalMs }));
      return { totalMs, stages: [...stages], calls: [...calls] };
    },
  };
}

export function saveStageTimings(timings) {
 const duration = step => timings.calls.filter(call => call.step === step).reduce((sum, call) => sum + call.ms, 0);
 return {
  validationMs: duration('erp-canonical-validation'),
  duplicateLookupMs: Math.max(duration('erp-duplicate-detail'), duration('db-date-duplicate')),
  writeMs: duration('erp-completion-write'),
  readbackMs: duration('erp-readback'),
  totalMs: timings.totalMs,
  scope: 'Through outcome persistence; excludes this final timing-audit update. Parallel stage durations overlap.',
  stages: timings.stages, calls: timings.calls,
 };
}
