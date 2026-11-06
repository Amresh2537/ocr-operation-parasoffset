// Read-only measurements of the paginated PDF list and source-ingest history.
import { MongoClient } from 'mongodb';
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';
import { resolveCompletedRows } from '../src/lib/completed-work.mjs';
for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 4, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 15000 });
const report = { checkedAt: new Date().toISOString(), scope: 'Read-only PDF page reads and historical ingest timing; listing persistence substituted with pure resolution. No ERP calls or writes.', measurements: {} };
try {
 await client.connect(); const actual = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
 const db = { collection(name) { const c = actual.collection(name); return Object.fromEntries(['find', 'findOne'].map(method => [method, (filter, options = {}) => c[method](filter, { ...options, maxTimeMS: 8000, signal: AbortSignal.timeout(15000) })])); } };
 const services = { reconcileCompletedWork: async (_db, rows, saved = rows) => resolveCompletedRows(rows, saved) };
 const { loadGroupListPage } = await applicationModule('src/lib/erp-group-pages.mjs', services, new Set(['src/lib/reconcile-completed-work.mjs']));
 for (let page = 1, cursor = null; page <= 2; page++) {
  const started = performance.now(); const body = await loadGroupListPage(db, cursor, { signal: AbortSignal.timeout(20000) });
  report.measurements['pdfGroupPage' + page] = { ms: Math.round(performance.now() - started), groups: body.groups.length, responseBytes: Buffer.byteLength(JSON.stringify(body)) }; cursor = body.nextCursor; if (!cursor) break;
 }
 const runs = await actual.collection('dispatch_sync_runs').find({ status: { $in: ['RECORDED', 'EVALUATED'] }, completedAt: { $exists: true } }, { projection: { _id: 0, startedAt: 1, completedAt: 1, documentsRecorded: 1, linesRecorded: 1 }, maxTimeMS: 8000 }).sort({ startedAt: -1 }).limit(20).toArray();
 const times = runs.map(r => new Date(r.completedAt) - new Date(r.startedAt)).filter(n => n >= 0).sort((a, b) => a - b);
 report.historicalDispatchSourceStorage = { samples: times.length, medianMs: times.length ? times[Math.ceil(times.length / 2) - 1] : null, maxMs: times.at(-1) ?? null, newest: runs[0]?.completedAt, note: 'Source receipt only, not ERP posting.' };
} catch (error) { report.failure = { name: error.name, code: error.code ?? null }; process.exitCode = 1; }
finally { await client.close(); await writeFile('reports/pdf-page-speed-2026-11-06.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
