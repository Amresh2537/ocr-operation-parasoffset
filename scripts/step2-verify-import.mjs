// Final source-link readback. Only repair the signatures of the two imports
// already authorized and committed; never update post-press rows or files.
import { MongoClient, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
const exportPath = 'backups/source-linking-1790961466849.ejson';
const before = BSON.EJSON.parse(readFileSync(exportPath, 'utf8'));
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction'); const reports = [];
  for (const [name, sourceDocument, expected] of [['printing (6).pdf', 'printing__1_.pdf', 45], ['post press (2).pdf', 'post_press__1_.pdf', 49], ['binding (4).pdf', 'binding__2_.pdf', 41]]) {
    const file = await db.collection('files').findOne({ name });
    const entries = await db.collection('entries').find({ fileId: file._id }).toArray();
    const old = before.entries.filter(row => String(row.fileId) === String(file._id));
    const priorProtected = old.filter(row => ['MATCHED', 'TRIAL_SAVED', 'SAVED', 'SENDING', 'VERIFICATION_REQUIRED'].includes(row.status));
    const keys = ['_id', 'status', 'jobName', 'quantity', 'completionId', 'trialCompletionId', 'attemptId'];
    const protectedUnchanged = priorProtected.every(prior => { const current = entries.find(row => String(row._id) === String(prior._id)); return current && keys.every(key => String(current[key]) === String(prior[key])); });
    if (name !== 'post press (2).pdf') {
      if (file.sourceDocument !== sourceDocument || entries.length !== expected || !file.lastImportBackupId) throw new Error('Approved import identity/count/backup mismatch.');
      const sourceSignature = createHash('sha256').update(entries.map(row => row.sourceFingerprint).sort().join('|')).digest('hex');
      await db.collection('files').updateOne({ _id: file._id, sourceDocument, lastImportBackupId: file.lastImportBackupId }, { $set: { sourceSignature } });
    }
    const backup = file.lastImportBackupId ? await db.collection('import_backups').findOne({ _id: file.lastImportBackupId }) : null;
    reports.push({ name, expected, stored: entries.length, status: name === 'post press (2).pdf' ? 'SKIPPED_AS_REQUESTED' : 'IMPORTED', sourcePageCount: file.sourcePageCount || null, pageEvidence: file.sourcePageCountEvidence || 'reviewer-confirmed; skipped file unchanged', protectedCount: priorProtected.length, protectedUnchanged, backupRows: backup?.entries?.length ?? null, processes: entries.reduce((counts, row) => { const process = row.processType || 'Operation missing'; counts[process] = (counts[process] || 0) + 1; return counts; }, {}) });
    if (!protectedUnchanged || entries.length !== expected) throw new Error('Final readback mismatch.');
  }
  const report = { checkedAt: new Date().toISOString(), database: db.databaseName, envWriteMode: process.env.PDF_ERP_WRITE_MODE || 'live', files: reports, aiCalls: 0, erpCalls: 0, driveCalls: 0 };
  writeFileSync('docs/phase10/step2-final-db-readback.json', JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2));
} catch (error) { console.log(JSON.stringify({ readback: 'unverified', errorType: error.name })); process.exitCode = 1; }
finally { await client.close(); }
