// Scoped October Excel replay through the unchanged application's received-push
// workflow. Preview is read-only; --post-verified is explicit live authorization.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';

const root = new URL('../', import.meta.url);
registerHooks({ resolve(specifier, context, next) {
  // This CLI executes server code in Node; the marker has no runtime services.
  if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
  if (specifier.startsWith('@/') || specifier.startsWith('.')) {
    const url = specifier.startsWith('@/') ? new URL(`src/${specifier.slice(2)}`, root) : new URL(specifier, context.parentURL);
    if (url.protocol === 'file:' && !/\.[a-z]+$/i.test(url.pathname)) {
      for (const extension of ['.js', '.mjs']) if (existsSync(fileURLToPath(url) + extension)) {
        return { url: pathToFileURL(fileURLToPath(url) + extension).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
} });

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const inputPath = process.argv[2];
const workbookPath = process.argv[3];
if (!inputPath || !workbookPath) throw Error('Parsed source and original workbook required.');
const apply = process.argv.includes('--post-verified');
const input = JSON.parse(await readFile(inputPath, 'utf8'));
const bytes = await readFile(workbookPath);
if (createHash('sha256').update(bytes).digest('hex') !== input.sha256) throw Error('Source workbook changed.');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset destination.');
const docs = input.documents.filter(doc => doc.voucherTypeName === 'GST SALE' && doc.date >= '2026-10-01' && doc.date <= '2026-10-31');
if (docs.length !== 92 || docs.reduce((n, doc) => n + doc.lines.length, 0) !== 325) throw Error('Unexpected October source scope.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 6, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000 });
const report = { checkedAt: new Date().toISOString(), period: '2026-10', sourceSha256: input.sha256, liveAuthorized: apply, excluded: [], results: [] };
try {
  await client.connect();
  const db = client.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (!policy?.enabled || !policy.companyKey || !policy.enabledBy) throw Error('Existing automatic-posting authorization required.');
  const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const stored = await db.collection('dispatch_documents').find({ companyKey: policy.companyKey, voucherTypeName: 'GST SALE', voucherNumber: { $in: docs.map(doc => doc.voucherNumber) } }).toArray();
  const eligible = [];
  for (const doc of docs) {
    const matches = stored.filter(row => row.voucherNumber === doc.voucherNumber && (row.date || row.voucherDate) === doc.date);
    if (matches.length !== 1) throw Error(`Missing/ambiguous stored voucher: ${doc.voucherNumber}`);
    const existing = matches[0];
    if (normalize(existing.company) !== policy.companyKey || existing.lines.length !== doc.lines.length) throw Error('Stored source identity differs.');
    for (const [index, line] of doc.lines.entries()) {
      for (const field of ['itemName', 'description', 'quantity', 'unit', 'rate', 'amount']) {
        if (String(line[field] ?? '') !== String(existing.lines[index][field] ?? '')) throw Error(`Source mismatch: ${doc.voucherNumber}, ${field}`);
      }
    }
    const ambiguous = doc.lines.some(line => {
      const text = `${line.itemName}\n${line.description}`;
      const jobs = new Set([...text.matchAll(/\b(?:JOB(?:\s*NO\.?)?|JC)\s*[:;#.\-]*\s*(\d+)/gi)].map(match => match[1]));
      const serials = new Set([...text.matchAll(/\bS\.?\s*No\.?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)/gi)].map(match => match[1]));
      return jobs.size > 1 || serials.size > 1;
    });
    if (ambiguous) report.excluded.push({ voucherNumber: doc.voucherNumber, reason: 'Multiple source Job/S.No references require explicit allocation.' });
    else eligible.push(existing.voucherGuid);
  }
  report.verifiedInvoices = docs.length;
  report.verifiedLines = 325;
  report.eligibleInvoices = eligible.length;
  const scope = { companyKey: policy.companyKey, voucherTypeName: 'GST SALE', voucherGuid: { $in: eligible }, voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } };
  const stateScope = { companyKey: policy.companyKey, voucherTypeName: 'GST SALE', voucherGuid: { $in: stored.map(doc => doc.voucherGuid) }, sourcePresent: true };
  const states = () => db.collection('dispatch_lines').aggregate([{ $match: stateScope }, { $group: { _id: '$processingState', count: { $sum: 1 } } }]).toArray();
  report.before = await states();
  if (apply) {
    // Process-local settings for this explicit request; no .env, saved policy,
    // bridge configuration, or application-wide write setting is changed.
    process.env.TALLY_COMPANY_NAME = stored[0].company;
    process.env.DISPATCH_WRITE_ENABLED = 'true';
    const { startReceivedPush, stepReceivedPush } = await import('../src/lib/dispatch-received-push.js');
    const key = `october-gst:${input.sha256}`;
    let run = await startReceivedPush(db, { type: 'automatic-received', userId: policy.enabledBy, companyKey: policy.companyKey, generation: policy.generation,
      authorization: 'User requested storing October details and posting verified entries in ERP.' }, { key, scope });
    report.runId = run.runId;
    console.log(JSON.stringify({ stage: 'started', invoices: report.verifiedInvoices, eligible: eligible.length, excluded: report.excluded, run }));
    while (run.status === 'RUNNING') {
      run = await stepReceivedPush(db, run.runId, key);
      report.results.push(run.lastResult);
      report.run = run;
      await writeFile('output/gst-october-reexport/posting-result.json', JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ stage: 'voucher', processed: run.processedVouchers, total: run.totalVouchers, result: run.lastResult, totals: run.totals }));
    }
    report.run = run;
  }
  report.after = await states();
  report.finishedAt = new Date().toISOString();
  await writeFile('output/gst-october-reexport/posting-result.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, results: undefined }));
} finally { await client.close(); }
