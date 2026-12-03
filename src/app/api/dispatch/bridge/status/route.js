import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from '@/lib/mongodb';
import { isBridgeTokenConfigured } from '@/lib/dispatch-bridge';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { expandDispatchSources } from '@/lib/dispatch-source-compression.mjs';
import { dispatchLastContact } from '@/lib/dispatch-connection-health.mjs';
import { syncHistorySnapshot } from '@/lib/dispatch-sync-history.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const serialize = ({ _id, ...row }) => ({ id: String(_id), ...expandDispatchSources(row) });
const runProjection = Object.fromEntries(['syncId', 'bridgeId', 'company', 'status', 'syncMode', 'reportOnly', 'startedAt', 'completedAt', 'maxAlterId', 'documentsRecorded', 'linesRecorded', 'alreadyKnownDocuments', 'staleDocuments', 'error'].map(key => [key, 1]));
const auditProjection = Object.fromEntries(['timestamp', 'lineId', 'syncId', 'sourceDoc', 'docType', 'docNo', 'date', 'client', 'lineItemRef', 'extractedFields', 'ruleResult', 'flags', 'overrideApplied', 'overrideField', 'overrideValue', 'overriddenBy', 'overrideAt', 'apiCall', 'apiResponse', 'outcome', 'transactionId', 'resolved', 'message', 'actor', 'postingProvenance'].map(key => [key, 1]));

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const params = new URL(request.url).searchParams;
    const view = params.get('view') || 'summary';
    const page = Number(params.get('page') || 1);
    const search = String(params.get('search') || '').trim();
    if (!['summary', 'runs', 'activity'].includes(view) || !Number.isSafeInteger(page) || page < 1 || page > 100000 || search.length > 150) return Response.json({ error: 'Invalid dispatch status filters.' }, { status: 400 });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const options = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    if (view === 'runs') {
      const configuredSource = process.env.TALLY_SPREADSHEET_ID?.trim();
      const workers = await scheduleMongoRead(() => db.collection('tally_sheet_sync_workers').find(
        configuredSource ? { _id: configuredSource } : {},
        { ...options, projection: { status: 1, heartbeatAt: 1, lastCompletedAt: 1, intervalMs: 1, 'summary.remaining': 1 } },
      ).limit(configuredSource ? 1 : 2).toArray(), { priority: 'interactive', signal });
      // Existing workers can be installed with --spreadsheet, without setting
      // the web application's environment. Use only an unambiguous source.
      if (!configuredSource && workers.length > 1) return Response.json({ error: 'Multiple sync sources are registered. Select the active source in server configuration.' }, { status: 409 });
      const sourceId = configuredSource || workers[0]?._id;
      if (!sourceId) return Response.json(syncHistorySnapshot(null, []), { headers: { 'Cache-Control': 'no-store' } });
      const records = await scheduleMongoRead(() => db.collection('tally_sheet_sync_audit').find(
        { spreadsheetId: sourceId }, { ...options, projection: { at: 1, status: 1, newRows: 1, changedRows: 1, conflictRows: 1 } },
      ).sort({ at: -1, _id: -1 }).limit(25).toArray(), { priority: 'interactive', signal });
      return Response.json(syncHistorySnapshot(workers[0], records), { headers: { 'Cache-Control': 'no-store' } });
    }
    const tasks = [
      () => db.collection('dispatch_settings').find({ _id: /^tally:/ }, { ...options, projection: { company: 1, bridgeId: 1, bridgeHealth: 1, lastAttemptAt: 1, lastSuccessfulSyncAt: 1, lastBridgeError: 1, watermark: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(10).toArray(),
      () => db.collection('dispatch_sync_runs').find({}, { ...options, projection: runProjection }).sort({ startedAt: -1 }).limit(view === 'summary' ? 1 : 25).toArray(),
    ];
    const auditPageSize = 25;
    let auditFilter = {};
    if (view === 'activity') {
      if (search) {
        const pattern = search.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
        auditFilter = { $or: ['docNo', 'client', 'outcome', 'ruleResult', 'message', 'syncId', 'lineItemRef', 'flags.code'].map(field => ({ [field]: { $regex: pattern, $options: 'i' } })) };
        if (/^\d+$/.test(search)) auditFilter.$or.push({ transactionId: Number(search) });
      }
      tasks.push(
        () => db.collection('dispatch_audit').find(auditFilter, { ...options, projection: auditProjection }).sort({ timestamp: -1, _id: -1 }).skip((page - 1) * auditPageSize).limit(auditPageSize).toArray(),
        () => db.collection('dispatch_audit').countDocuments(auditFilter, options),
        () => db.collection('dispatch_sync_commands').find({}, { ...options, projection: { mode: 1, status: 1, requestedAt: 1, completedAt: 1, error: 1 } }).sort({ requestedAt: -1 }).limit(10).toArray(),
      );
    }
    const [settings, runs, auditRows, auditTotal, commands] = await Promise.all(tasks.map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    const staleAfterMinutes = Math.max(15, Number(process.env.DISPATCH_STALE_BRIDGE_MINUTES) || 45);
    return Response.json({
      configured: {
        enabled: String(process.env.DISPATCH_ENABLED).toLowerCase() === 'true', token: isBridgeTokenConfigured(),
        company: Boolean(process.env.TALLY_COMPANY_NAME?.trim()), companyName: process.env.TALLY_COMPANY_NAME?.trim() || '',
        writesEnabled: String(process.env.DISPATCH_WRITE_ENABLED).toLowerCase() === 'true', writeMode: process.env.ERP_DISPATCH_WRITE_MODE || 'legacy-batch',
      },
      connections: settings.map(({ _id, ...row }) => ({ id: String(_id), ...row, stale: !dispatchLastContact(row) || Date.now() - dispatchLastContact(row) > staleAfterMinutes * 60_000 })),
      lastRun: runs[0] ? serialize(runs[0]) : null,
      ...(view !== 'summary' ? { runs: runs.map(serialize) } : {}),
      ...(view === 'activity' ? { auditRows: auditRows.map(serialize), commands: commands.map(serialize), auditPage: page, auditPages: Math.max(1, Math.ceil(auditTotal / auditPageSize)), auditTotal } : {}),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
