export function createStepTimer(flow, id = "", sink = console.info, clock = () => performance.now()) {
  const started = clock();
  let last = started;
  return {
    mark(step) {
      const current = clock();
      sink(JSON.stringify({ event: "pdf_workflow_timing", flow, id: String(id), step, ms: Math.round(current - last) }));
      last = current;
    },
    finish() {
      const current = clock();
      sink(JSON.stringify({ event: "pdf_workflow_timing", flow, id: String(id), step: "total", ms: Math.round(current - started) }));
    },
  };
}
