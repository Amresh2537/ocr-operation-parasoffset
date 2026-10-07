// Authorized local migration: supplied JSON only, no ERP or Drive calls.
// Reviewer confirmed source pages 8/10/7; protected post-press is skipped.
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';
import { suppliedSourceSpecs } from '../src/lib/production-view.mjs';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const fileIds = {};
  for (const spec of suppliedSourceSpecs) {
    const candidates = await db.collection('files').find({ name: spec.target }).toArray();
    if (candidates.length !== 1) throw new Error(`Expected one explicitly approved source: ${spec.target}.`);
    fileIds[spec.document] = String(candidates[0]._id);
  }
  const sourceChecks = Object.fromEntries(suppliedSourceSpecs.map(spec => [spec.document, { pageCount: spec.pages, rowCount: spec.rows, confirmed: true }]));
  const { POST } = await applicationModule('src/app/api/imports/pre-extracted/route.js', {
    database: async () => db,
    // Local migration authorization was supplied by the user, not a web session.
    hasErpSession: async () => true,
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
  const request = body => new Request('http://local-migration/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const preflight = await POST(request({ fileIds, sourceChecks, preflight: true }));
  const preflightBody = await preflight.json();
  if (!preflight.ok) throw new Error('Import preflight failed. No replacement attempted.');
  // Post-press must not be imported, including if its protected statuses change.
  const post = preflightBody.results.find(r => r.sourceDocument === 'post_press__1_.pdf');
  if (post.status !== 'PROTECTED_CONFIRMATION_REQUIRED') throw new Error('Post-press protection changed. Stop and review before migration.');
  const response = await POST(request({ fileIds, sourceChecks }));
  const result = await response.json();
  if (!response.ok) throw new Error('Import failed; inspect the transaction result before retrying.');
  const report = { checkedAt: new Date().toISOString(), pageCounts: 'reviewer-confirmed; Drive measurement unverified', backupExport: 'backups/source-linking-1790961466849.ejson', ...result };
  writeFileSync('docs/phase10/step2-import-report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.log(JSON.stringify({ migration: 'stopped', errorType: error.name, reason: error.message.startsWith('Expected one') || /^(Post-press|Import)/.test(error.message) ? error.message : 'Database operation failed; transaction completion unverified.' }));
  process.exitCode = 1;
} finally { await client.close(); }
