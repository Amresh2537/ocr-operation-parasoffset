// Exercise local GET handler code with read-only Mongo I/O. No HTTP sessions,
// writes, index setup, ERP requests, sync commands or extraction are performed.
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';
for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 4, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 15000 });
const measurements = [];
let signal;
try {
  await client.connect();
  const actual = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const db = { collection(name) {
    const collection = actual.collection(name);
    return Object.fromEntries(['find', 'aggregate', 'findOne', 'countDocuments'].map(method => [method, (query, options = {}) => {
      const start = Date.now();
      const result = collection[method](query, { ...options, signal, maxTimeMS: options.maxTimeMS || 10000 });
      const finish = value => { measurements.push({ collection: name, method, ms: Date.now() - start, rows: Array.isArray(value) ? value.length : undefined, bytes: Buffer.byteLength(JSON.stringify(value ?? null)) }); return value; };
      if (['find', 'aggregate'].includes(method)) {
        const original = result.toArray.bind(result);
        result.toArray = async () => finish(await original());
        return result;
      }
      return result.then(finish);
    }]));
  } };
  const services = { database: async () => db, canAccessDispatch: async () => true, isBridgeTokenConfigured: () => true, erpSession: async () => ({}), isErpAdminSession: async () => true,
    errorResponse: error => Response.json({ error: error.name, code: error.code ?? null, message: error.message }, { status: 500 }) };
  const reports = [];
  for (const [module, path] of [
    ['bridge/status', '/api/dispatch/bridge/status?summary=1'],
    ['bridge/status', '/api/dispatch/bridge/status'],
    ['bridge/status', '/api/dispatch/bridge/status?view=runs'],
    ['bridge/status', '/api/dispatch/bridge/status?view=activity&page=1'],
    ['bridge/status', '/api/dispatch/bridge/status?view=activity&page=2'],
    ['entries', '/api/dispatch/entries?view=review'],
    ['progress', '/api/dispatch/progress'],
    ['pipeline', '/api/dispatch/pipeline?date=2026-11-06'],
    ['pipeline', '/api/dispatch/pipeline?view=gaps&year=2026'],
    ['fetch-history', '/api/dispatch/fetch-history'],
  ]) {
    signal = AbortSignal.timeout(25000);
    measurements.length = 0;
    const route = await applicationModule(`src/app/api/dispatch/${module}/route.js`, services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/dispatch-bridge.js', 'src/lib/erp.js']));
    const start = Date.now();
    const response = await route.GET(new Request(`http://diagnostic${path}`, { signal }));
    const body = await response.text();
    const report = { path, status: response.status, ms: Date.now() - start, responseBytes: Buffer.byteLength(body), queries: [...measurements], ...(!response.ok ? { error: JSON.parse(body) } : {}) };
    reports.push(report);
    console.log(JSON.stringify(report));
  }
  await mkdir('reports/dispatch-loading-2026-11-06', { recursive: true });
  const suffix = process.argv.includes('--after') ? 'after' : 'before';
  await writeFile(`reports/dispatch-loading-2026-11-06/${suffix}.json`, JSON.stringify({ checkedAt: new Date().toISOString(), reports }, null, 2));
} catch (error) { console.error(JSON.stringify({ failure: { name: error.name, code: error.code || null } })); process.exitCode = 1; }
finally { await client.close(); }
