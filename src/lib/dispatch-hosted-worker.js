import "server-only";
import { after } from 'next/server';
import { runHostedDispatchWorkers } from './dispatch-received-push';

export function scheduleReceivedProcessing(db) {
  after(async () => {
    try { await runHostedDispatchWorkers(db); }
    catch (error) {
      console.error(JSON.stringify({ event: 'dispatch_received_worker_deferred', name: error.name, code: error.code || null }));
    }
  });
}
