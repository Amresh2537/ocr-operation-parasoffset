// Read-only production observations. Never imports database() (which creates
// indexes), starts workers, calls ERP POST, or prints source/user/credential data.
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import { loadWorkspaceEntries } from '../src/lib/workspace-entries.mjs';
import { productionEntryProjection, workspaceEntryProjection } from '../src/lib/entry-projections.mjs';
import { completionProjection, needsWork } from '../src/lib/completed-work.mjs';
import { groupListProjection, erpGroupList } from '../src/lib/erp-groups.mjs';

const report = { checkedAt: new Date().toISOString(), scope: 'Read-only database and ERP GETs; no ERP writes, workers, index changes or OCR.', measurements: {}, historicalSaveTimings: {} };
const fieldsOnly = process.argv.includes('--field-sizes-only');
const output = process.env.PDF_AUDIT_REPORT || `reports/loading-save-${fieldsOnly ? 'fields' : process.argv.includes('--optimized') ? 'audit-optimized' : 'audit'}-2026-10-18.json`;
const client = new MongoClient(process.env.MONGODB_URI || '', { maxPoolSize: 6, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 60000 });
const measure = async (name, action) => {
  const start = performance.now();
  const result = await action();
  report.measurements[name] = { ms: Math.round(performance.now() - start) };
  return result;
};
const summary = numbers => {
  const sorted = numbers.filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = fraction => sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] : null;
  return { samples: sorted.length, medianMs: percentile(0.5), p90Ms: percentile(0.9), maxMs: sorted.at(-1) ?? null };
};
try {
  await measure('databaseConnection', () => client.connect());
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  await measure('databasePing', () => db.command({ ping: 1 }));
  const entries = db.collection('entries');
  if (fieldsOnly) {
    report.topWorkspaceFields = await entries.aggregate([
      { $project: productionEntryProjection },
      { $project: { fields: { $objectToArray: '$$ROOT' } } },
      { $unwind: '$fields' },
      { $group: { _id: '$fields.k', bytes: { $sum: { $bsonSize: { value: '$fields.v' } } } } },
      { $sort: { bytes: -1 } }, { $limit: 16 },
    ], { maxTimeMS: 20000 }).toArray();
  } else {
  const groupRows = await measure('groupListRead', () => entries.find({}, { projection: groupListProjection, maxTimeMS: 20000 }).toArray());
  report.measurements.groupListRead.rows = groupRows.length;
  report.measurements.groupListRead.bytes = Buffer.byteLength(JSON.stringify(groupRows));
  report.pendingGroups = erpGroupList(groupRows).filter(group => group.pending > 0).length;
  const summaryRows = await measure('workspaceSummaryRead', () => entries.find({}, { projection: completionProjection, maxTimeMS: 20000 }).toArray());
  report.measurements.workspaceSummaryRead.rows = summaryRows.length;
  report.measurements.workspaceSummaryRead.bytes = Buffer.byteLength(JSON.stringify(summaryRows));
  const workspaceRows = await measure('fullWorkspaceRead', () => loadWorkspaceEntries(entries, workspaceEntryProjection));
  report.measurements.fullWorkspaceRead.rows = workspaceRows.length;
  report.measurements.fullWorkspaceRead.bytes = Buffer.byteLength(JSON.stringify(workspaceRows));
  report.measurements.fullWorkspaceRead.pendingRows = workspaceRows.filter(needsWork).length;
  const attempts = await db.collection('production_save_attempts').find({ outcome: { $in: ['SAVED', 'ALREADY_SAVED'] } }, { projection: { _id: 0, timings: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(200).toArray();
  report.historicalWindow = { samples: attempts.length, newest: attempts[0]?.createdAt || null, oldest: attempts.at(-1)?.createdAt || null };
  for (const field of ['totalMs', 'validationMs', 'duplicateLookupMs', 'writeMs', 'readbackMs']) {
    report.historicalSaveTimings[field] = summary(attempts.map(row => row.timings?.[field]).filter(value => typeof value === 'number' && value > 0));
  }
  report.activeQueue = await db.collection('production_save_queue').aggregate([
    { $match: { status: { $in: ['PREPARING', 'QUEUED', 'RUNNING'] } } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ], { maxTimeMS: 10000 }).toArray();
  if (process.env.ERP_SCHEDULE_API_KEY) {
    const row = await entries.findOne({ status: 'SAVED', selectedOperationId: { $gt: 0 } }, { projection: { _id: 0, selectedOperationId: 1 } });
    if (row) {
      const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
      for (let run = 1; run <= 2; run++) {
        await measure(`erpOperationGet${run}`, async () => {
          const response = await fetch(`${base}/api/schedule/operations/${Number(row.selectedOperationId)}`, { headers: { Authorization: `Bearer ${process.env.ERP_SCHEDULE_API_KEY}` }, redirect: 'error', signal: AbortSignal.timeout(30000) });
          await response.arrayBuffer();
          if (!response.ok) throw Object.assign(Error('ERP GET failed'), { code: `HTTP_${response.status}` });
        });
      }
    }
  }
  }
} catch (error) {
  report.failure = { name: error.name, code: error.code || 'read_failed' };
  process.exitCode = 1;
} finally {
  await client.close();
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
