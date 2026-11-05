// Explicitly scoped reset for a stopped bridge. Never deletes ERP posting history.
import { MongoClient, BSON } from 'mongodb';
import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';

const companyIndex = process.argv.indexOf('--company');
const company = companyIndex < 0 ? '' : process.argv[companyIndex + 1]?.trim();
if (!company) throw new Error('Supply --company with the exact Tally company name.');
const apply = process.argv.includes('--apply');
const allImports = process.argv.includes('--all-imports');
const key = company.toLocaleLowerCase('en-IN').replace(/\s+/g, ' ');
const companyFilter = { companyKey: key };
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, socketTimeoutMS: 120000 });

try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const protectedFilter = { ...companyFilter, $or: [
    { processingState: { $in: ['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'] } },
    { attemptId: { $exists: true } }, { erpTransactionId: { $exists: true } },
  ] };
  const protectedGuids = await db.collection('dispatch_lines').distinct('voucherGuid', protectedFilter);
  const filter = allImports ? companyFilter : { ...companyFilter, voucherGuid: { $nin: protectedGuids } };
  const [documents, lines, protectedLines, leases, receiving] = await Promise.all([
    db.collection('dispatch_documents').countDocuments(filter),
    db.collection('dispatch_lines').countDocuments(filter),
    db.collection('dispatch_lines').countDocuments(protectedFilter),
    db.collection('dispatch_documents').countDocuments({ ...filter, 'writeLock.expiresAt': { $gt: new Date() } }),
    db.collection('dispatch_sync_runs').countDocuments({ ...filter, status: 'RECEIVING', startedAt: { $gt: new Date(Date.now() - 5 * 60_000) } }),
  ]);
  const plan = { company, database: db.databaseName, eligibleDocuments: documents, eligibleLines: lines, protectedLines, allImports, activeWriteLeases: leases, activeReceivingBatches: receiving, apply };
  console.log(JSON.stringify(plan, null, 2));
  if (!apply) process.exitCode = 0;
  else {
    if (leases || receiving) throw new Error('Reset blocked: an upload is still active. Stop the bridge and wait for in-flight requests.');
    const startedAt = new Date();
    const backup = path.resolve('backups', `tally-import-${startedAt.toISOString().replace(/[:.]/g, '-')}`);
    await mkdir(backup, { recursive: true });
    const ids = {};
    const postingHistory = [];
    for (const name of ['dispatch_documents', 'dispatch_lines']) {
      ids[name] = [];
      const file = await open(path.join(backup, `${name}.jsonl`), 'wx');
      try {
        for await (const row of db.collection(name).find(filter).batchSize(5)) {
          await file.write(`${BSON.EJSON.stringify(row, { relaxed: false })}\n`);
          ids[name].push(row._id);
          if (allImports && name === 'dispatch_lines' && protectedGuids.includes(row.voucherGuid)) {
            postingHistory.push({ resetAt: startedAt, companyKey: key, voucherGuid: row.voucherGuid, lineIdentity: row.lineIdentity, originalLineId: row._id, snapshot: row });
          }
        }
        await file.sync();
        console.log(JSON.stringify({ backedUp: name, rows: ids[name].length }));
      } finally { await file.close(); }
    }
    await writeFile(path.join(backup, 'manifest.json'), JSON.stringify({ ...plan, startedAt, counts: Object.fromEntries(Object.entries(ids).map(([name, list]) => [name, list.length])), state: 'BACKED_UP' }, null, 2));
    const session = client.startSession();
    let deleted;
    try {
      await session.withTransaction(async () => {
        const changed = await db.collection('dispatch_documents').countDocuments({ ...filter, updatedAt: { $gte: startedAt } }, { session });
        const protectedNow = await db.collection('dispatch_lines').countDocuments({ ...protectedFilter, voucherGuid: { $nin: protectedGuids } }, { session });
        const activeNow = await db.collection('dispatch_documents').countDocuments({ ...filter, 'writeLock.expiresAt': { $gt: new Date() } }, { session });
        if (changed || (!allImports && protectedNow) || activeNow) throw new Error('Data changed during backup. No reset was performed; stop all bridge activity and retry.');
        if (postingHistory.length) await db.collection('dispatch_import_reset_history').insertMany(postingHistory, { session });
        deleted = {};
        for (const name of ['dispatch_lines', 'dispatch_documents']) {
          const result = await db.collection(name).deleteMany({ ...filter, _id: { $in: ids[name] } }, { session });
          if (result.deletedCount !== ids[name].length) throw new Error('Snapshot changed during reset; transaction rolled back.');
          deleted[name] = result.deletedCount;
        }
      });
    } finally { await session.endSession(); }
    await writeFile(path.join(backup, 'result.json'), JSON.stringify({ deleted, archivedPostingHistoryRows: postingHistory.length, completedAt: new Date(), preserved: ['dispatch_audit', 'dispatch_sync_runs', 'dispatch_settings', 'ERP transactions'] }, null, 2));
    const remaining = { documents: await db.collection('dispatch_documents').countDocuments(companyFilter), lines: await db.collection('dispatch_lines').countDocuments(companyFilter) };
    console.log(JSON.stringify({ backup, deleted, archivedPostingHistoryRows: postingHistory.length, remaining, nextStep: 'Deploy source-refresh fix, then run full report-only reconciliation from watermark zero.' }, null, 2));
  }
} catch (error) {
  // Do not print connection strings or raw MongoDB exceptions containing secrets.
  console.error(error.name?.startsWith('Mongo') ? `Database operation failed (${error.name}).` : error.message);
  process.exitCode = 1;
} finally { await client.close(); }
