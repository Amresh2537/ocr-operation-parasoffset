// User-authorized supplied-JSON migration. Only Mongo I/O; no ERP, AI or Drive calls.
import { MongoClient, ObjectId, BSON } from 'mongodb';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';
import { suppliedSourceSpecs } from '../src/lib/production-view.mjs';
import { isProtectedImportRow } from '../src/lib/supplied-import.mjs';
const { EJSON } = BSON;
const apply = process.argv.includes('--apply');
const envHash = () => createHash('sha256').update(readFileSync('.env.local')).digest('hex');
const initialEnvHash = envHash();
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
const sourceDocument = 'post_press__1_.pdf';
let report;
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const files = await db.collection('files').find({ name: 'post press (2).pdf' }).toArray();
  if (files.length !== 1) throw new Error('Source selection is not unique.');
  const file = files[0];
  const rows = await db.collection('entries').find({ fileId: file._id }).sort({ rowIndex: 1 }).toArray();
  const protectedRows = rows.filter(isProtectedImportRow);
  if (rows.length !== 49 || protectedRows.length !== 3) throw new Error('Expected 49 post-press rows and exactly 3 protected records.');
  for (const [page, suffix, quantity] of [[3, null, 1615], [8, 'Day Row 2', 3960], [8, 'Night Row 5', 1530]]) {
    if (protectedRows.filter(row => row.page === page && row.quantity === quantity && (!suffix || row.sourceRow.endsWith(suffix))).length !== 1) throw new Error('Protected records differ from the approved locations/quantities.');
  }
  const otherIds = await db.collection('files').find({ name: { $in: ['printing (6).pdf', 'binding (4).pdf'] } }).toArray();
  const otherRows = await db.collection('entries').find({ fileId: { $in: otherIds.map(item => item._id) } }).sort({ _id: 1 }).toArray();
  const serialize = value => EJSON.stringify(value, { relaxed: false });
  const sourceInventory = suppliedSourceSpecs.map(spec => {
    const sourceFile = spec.document === sourceDocument ? file : otherIds.find(item => item.name === spec.target);
    const entries = spec.document === sourceDocument ? rows : otherRows.filter(row => String(row.fileId) === String(sourceFile?._id));
    if (!sourceFile || entries.length !== spec.rows || sourceFile.sourceDocument !== spec.document || entries.some(row => String(row.driveFileId) !== String(sourceFile.driveFileId))) throw new Error('Source selection/count/link readback mismatch.');
    return { fileName: spec.target, stored: entries.length, expected: spec.rows, linked: true, pageCount: sourceFile.sourcePageCount, pageEvidence: 'reviewer-confirmed; independent PDF measurement unverified' };
  });
  const beforeProtected = serialize(protectedRows);
  const beforeOther = serialize(otherRows);
  const { POST } = await applicationModule('src/app/api/imports/pre-extracted/route.js', {
    database: async () => db,
    hasErpSession: async () => true,
    errorResponse: () => Response.json({ error: 'Import stopped; database result unverified.' }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
  const spec = suppliedSourceSpecs.find(item => item.document === sourceDocument);
  const input = { sourceDocuments: [sourceDocument], fileIds: { [sourceDocument]: String(file._id) }, sourceChecks: { [sourceDocument]: { pageCount: spec.pages, rowCount: spec.rows, confirmed: true } }, preserveProtectedIds: { [sourceDocument]: protectedRows.map(row => String(row._id)) } };
  const call = async body => {
    const response = await POST(new Request('http://local-migration/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    if (!response.ok) throw new Error('Import route stopped.');
    return response.json();
  };
  const preflight = await call({ ...input, preflight: true });
  if (preflight.results[0].status !== 'READY') throw new Error('Import preflight is not ready.');
  report = { checkedAt: new Date().toISOString(), action: apply ? 'apply' : 'read-only preflight', protectedRows: preflight.results[0].protectedRows, pages: '10 reviewer-confirmed; independent PDF measurement unverified', sourceInventory, preflight };
  if (apply) {
    // Private local export is durable before the transaction creates its own Mongo backup.
    mkdirSync('backups', { recursive: true, mode: 0o700 });
    const backupPath = `backups/post-press-before-${Date.now()}.ejson`;
    writeFileSync(backupPath, serialize({ file, entries: rows }), { mode: 0o600, flag: 'wx' });
    const exported = EJSON.parse(readFileSync(backupPath, 'utf8'));
    if (serialize(exported.entries) !== serialize(rows)) throw new Error('Backup export readback mismatch.');
    report.backupExport = backupPath;
    report.import = await call(input);
    if (report.import.results[0].rows !== 46 || report.import.results[0].preserved !== 3) throw new Error('Replacement counts differ; inspect database before any retry.');
    const loaded = await db.collection('entries').find({ fileId: file._id }).sort({ rowIndex: 1 }).toArray();
    const afterProtected = loaded.filter(row => protectedRows.some(original => String(original._id) === String(row._id)));
    // Sort by original index to compare every field, including history and save references.
    if (serialize(afterProtected) !== beforeProtected) throw new Error('Protected record readback mismatch.');
    const afterOther = await db.collection('entries').find({ fileId: { $in: otherIds.map(item => item._id) } }).sort({ _id: 1 }).toArray();
    if (serialize(afterOther) !== beforeOther) throw new Error('Other source rows changed.');
    const backup = await db.collection('import_backups').findOne({ _id: new ObjectId(report.import.results[0].backupId) });
    if (!backup || backup.entries.length !== 49) throw new Error('Mongo backup readback mismatch.');
    const missing = loaded.filter(row => row.sourceOperationMissing);
    if (loaded.length !== 49 || missing.length !== 1 || missing[0].page !== 2 || missing[0].processType) throw new Error('Missing-operation readback mismatch.');
    report.readback = { stored: loaded.length, replacements: 46, protectedUnchanged: true, printingBindingUnchanged: true, mongoBackupRows: backup.entries.length, missingOperation: missing.map(({ page, sourceRow, processType }) => ({ page, sourceRow, processType })), liveErpWrites: 0, aiExtractions: 0 };
  }
  if (envHash() !== initialEnvHash) throw new Error('Environment file changed during migration.');
  report.envUnchanged = true;
  mkdirSync('docs/phase10', { recursive: true });
  writeFileSync(`docs/phase10/post-press-${apply ? 'import' : 'preflight'}-report.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ action: report.action, sourceInventory: report.sourceInventory, backupExport: report.backupExport, preflightStatus: report.preflight.results[0].status, protectedRows: report.protectedRows, readback: report.readback, envUnchanged: report.envUnchanged }, null, 2));
} catch (error) {
  if (report) writeFileSync('docs/phase10/post-press-stopped-report.json', JSON.stringify({ ...report, stopped: true, result: 'unverified' }, null, 2) + '\n');
  console.log(JSON.stringify({ migration: 'stopped', errorType: error.name, result: 'unverified; no automatic retry', reason: error.name === 'MongoServerSelectionError' ? 'Mongo connection unavailable' : /^(Source selection|Expected 49|Protected records|Import route|Import preflight|Backup export|Replacement counts|Protected record readback|Other source rows|Mongo backup|Missing-operation|Environment file)/.test(error.message) ? error.message : 'Database check failed; connection details withheld' }));
  process.exitCode = 1;
} finally { await client.close(); }
