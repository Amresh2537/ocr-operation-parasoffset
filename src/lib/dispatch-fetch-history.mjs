import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { dispatchLastContact } from './dispatch-connection-health.mjs';
export function fetchRunLabel(run) {
  if (run.status === 'FAILED') return Number(run.documentsRecorded) > 0 ? 'Failed after partial receipt' : 'Fetch failed';
  if (run.status === 'RECEIVING') return 'Receiving data';
  if (Number(run.documentsRecorded) > 0) return 'Data received';
  if (Number(run.alreadyKnownDocuments) > 0) return 'Existing vouchers checked';
  if (Number(run.staleDocuments) > 0) return 'Older versions skipped';
  return 'No new data';
}

export function fetchConnectionStatus(connection, now = Date.now()) {
  const seen = dispatchLastContact(connection);
  if (!seen || now - seen > 45 * 60_000) return 'Offline / no recent contact';
  return connection.bridgeHealth === 'FAILED' ? 'Connected — sync needs attention' : 'Recently connected';
}

export function fetchTime(value) {
  if (!value) return 'Not received yet';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Kolkata' });
}

export function fetchHistoryQuery(params) {
  const page = Number(params.get('page') || 1);
  const view = params.get('view') || 'batches';
  const bridgeId = String(params.get('bridgeId') || '').trim();
  const search = String(params.get('search') || '').trim();
  const syncId = String(params.get('syncId') || '').trim();
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !['batches', 'items'].includes(view) || bridgeId.length > 200 || search.length > 150
    || (syncId && !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(syncId))) throw Object.assign(new Error('Invalid fetch history filters.'), { status: 400 });
  const scope = bridgeId ? { bridgeId } : {};
  const filter = { ...scope, ...(syncId ? { syncId } : {}), ...(view === 'items' ? { ruleResult: 'tally_source_ingest', date: { $gte: dispatchProgressFrom } } : {}) };
  if (search) {
    const regex = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = (view === 'items' ? ['docNo', 'client', 'extractedFields.itemName', 'extractedFields.jobReference'] : ['syncId', 'bridgeId', 'company']).map(field => ({ [field]: { $regex: regex, $options: 'i' } }));
  }
  return { page, pageSize: 25, view, scope, filter };
}
