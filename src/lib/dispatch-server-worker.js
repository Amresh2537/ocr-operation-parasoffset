import "server-only";
import { database } from './mongodb';
import { dispatchWritesEnabled } from './dispatch-erp-client';
import { runHostedDispatchWorkers } from './dispatch-received-push';
import { startDispatchWorkerLoop } from './dispatch-worker-loop.mjs';

export function startDispatchServerWorker() {
  // Frozen serverless instances need the authenticated /api/automation/dispatch
  // scheduler. A resident Node server can continue without bridge/page traffic.
  if (process.env.VERCEL || process.env.NEXT_PHASE === 'phase-production-build') return;
  const key = '__parasDispatchServerWorker';
  if (globalThis[key]) return;
  globalThis[key] = startDispatchWorkerLoop({
    enabled: () => dispatchWritesEnabled() && String(process.env.DISPATCH_ENABLED).toLowerCase() === 'true'
      && Boolean(process.env.TALLY_COMPANY_NAME),
    run: async () => {
      const db = await database({ ensureIndexes: false });
      // The worker checks the saved administrator policy and generation before
      // every voucher. Starting the server cannot authorize new writes itself.
      await runHostedDispatchWorkers(db);
    },
    onError: error => console.error(JSON.stringify({ event: 'dispatch_server_worker_deferred', name: error.name, code: error.code || null })),
  });
}
