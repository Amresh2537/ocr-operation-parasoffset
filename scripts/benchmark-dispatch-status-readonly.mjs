// Invoke the real GET handler with read-only Mongo and diagnostic auth stubs.
// This measures handler/database work, not network or login time.
import { MongoClient } from 'mongodb';
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 15000 });
const report = { checkedAt: new Date().toISOString(), readOnly: true, diagnosticAuthorization: true, samples: [] };
try {
  await client.connect();
  const actual = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  let queries;
  const db = { collection(name) { return { async findOne(query, options) {
    const start = performance.now();
    const result = await actual.collection(name).findOne(query, { ...options, maxTimeMS: 8000 });
    queries.push({ collection: name, ms: Math.round(performance.now() - start), bytes: Buffer.byteLength(JSON.stringify(result)) });
    return result;
  } }; } };
  const { GET } = await applicationModule('src/app/api/dispatch/automation/route.js', {
    database: async () => db, canAccessDispatch: async () => true, erpSession: async () => ({}), isErpAdminSession: async () => true,
    scheduleReceivedProcessing: () => { throw Error('Read-only benchmark must not schedule writes'); },
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/dispatch-hosted-worker.js']));
  for (let sample = 0; sample < 3; sample++) {
    queries = [];
    const start = performance.now();
    const response = await GET();
    const result = await response.json();
    if (!response.ok) throw Error('Status GET failed');
    report.samples.push({ status: response.status, ms: Math.round(performance.now() - start),
      bytes: Buffer.byteLength(JSON.stringify(result)), queries, result });
  }
  await writeFile('reports/dispatch-status-speed-fix-2026-11-11.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await client.close(); }
