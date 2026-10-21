import nextEnv from '@next/env';
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';
import { groupListProjection } from '../src/lib/erp-groups.mjs';
import { needsWork, resolveCompletedRows } from '../src/lib/completed-work.mjs';
import { productionDuplicateKey, findErpDuplicate } from '../src/lib/production-duplicate.mjs';

nextEnv.loadEnvConfig(process.cwd());
const report = { checkedAt: new Date().toISOString(), scope: 'Mongo find and ERP GET only; no remote writes', matches: [], uncertainMatches: [], failures: [], uncheckable: [] };
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
const ref = row => ({ id: String(row._id), fileName: row.fileName, page: row.page, sourceRow: row.sourceRow, jobCardNumber: row.jobCardNumber, operationId: row.selectedOperationId || row.operationId, quantity: row.quantity, workDate: row.workDate, status: row.status });
try {
  await client.connect();
  const rows = await client.db(process.env.MONGODB_DB || 'paras_pdf_extraction').collection('entries').find({}, { projection: groupListProjection, maxTimeMS: 20000 }).toArray();
  const pending = resolveCompletedRows(rows).filter(needsWork);
  report.pendingRows = pending.length;
  const operations = new Map();
  for (const row of pending) {
    if (!productionDuplicateKey(row)) { report.uncheckable.push(ref(row)); continue; }
    const operationId = Number(row.selectedOperationId || row.operationId);
    if (!operations.has(operationId)) operations.set(operationId, []);
    operations.get(operationId).push(row);
  }
  report.operations = operations.size;
  report.checkedRows = 0;
  if (!process.env.ERP_SCHEDULE_API_KEY) throw Error('ERP read credential unavailable');
  const tasks = [...operations];
  let next = 0;
  const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < tasks.length) {
      const [operationId, candidates] = tasks[next++];
      try {
        const response = await fetch(`${base}/api/schedule/operations/${operationId}`, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${process.env.ERP_SCHEDULE_API_KEY}` }, redirect: 'manual', signal: AbortSignal.timeout(25000) });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const detail = await response.json();
        if (!Array.isArray(detail.completions)) throw Error('Completion history unavailable');
        for (const row of candidates) {
          const match = findErpDuplicate(detail.completions, { ...row, selectedOperationId: operationId });
          report.checkedRows++;
          if (!match) continue;
          const result = { ...ref(row), completionId: match.id, completionDate: match.workDate, dateUnverified: match.duplicateDateUnverified, shiftUnverified: match.duplicateShiftUnverified };
          (match.duplicateDateUnverified || match.duplicateShiftUnverified ? report.uncertainMatches : report.matches).push(result);
        }
      } catch (error) {
        report.failures.push({ operationId, rows: candidates.length, reason: /^HTTP \d+$|^Completion history unavailable$/.test(error.message) ? error.message : 'ERP read failed' });
      }
    }
  }));
} catch { report.error = 'Audit could not finish; database or ERP access unavailable'; process.exitCode = 1; }
finally { await client.close(); }
const path = 'reports/pending-erp-readonly-audit.json';
writeFileSync(path, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, uncheckable: report.uncheckable.length, reportPath: path }, null, 2));
