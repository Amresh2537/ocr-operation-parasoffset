import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { dispatchProgressFrom } from '@/lib/dispatch-progress.mjs';
import { dispatchEntryDateRange } from '@/lib/dispatch-financial-year.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const params = new URL(request.url).searchParams;
    const includeHistory = params.get('history') === '1';
    const dates = params.has('fy') ? { voucherDate: dispatchEntryDateRange(params) } : !includeHistory ? { voucherDate: { $gte: dispatchProgressFrom } } : {};
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const db = await database({ ensureIndexes: false, interactive: true });
    const names = await scheduleMongoRead(() => db.collection('dispatch_lines').distinct('partyName',
      { ...dates, partyName: { $type: 'string', $ne: '' } },
      { maxTimeMS: 8000, signal }), { priority: 'interactive', signal });
    return Response.json({ parties: names.sort((a, b) => a.localeCompare(b)) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
