import { backgroundOperation } from '@/lib/background-operation';
import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession } from '@/lib/erp';
import { processDispatchLines } from '@/lib/dispatch-processing';
import { errorResponse } from '@/lib/http';
import { dispatchProgressFrom } from '@/lib/dispatch-progress.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const exclude = new URL(request.url).searchParams.get('exclude');
    if (exclude && !/^[a-f\d]{24}$/i.test(exclude)) return Response.json({ error: 'Invalid dispatch line.' }, { status: 400 });
    const db = await database({ ensureIndexes: false, interactive: true });
    const cutoff = new Date(Date.now() - 10 * 60_000);
    const rows = await db.collection('dispatch_lines').find({
      sourcePresent: true,
      reviewHold: { $exists: false },
      voucherDate: { $gte: dispatchProgressFrom },
      ...(exclude ? { _id: { $ne: new ObjectId(exclude) } } : {}),
      $or: [
        { processingState: 'UNPROCESSED' },
        { processingState: 'ERROR', evaluatedAt: { $lt: cutoff } },
        { processingState: 'REVIEW_REQUIRED', reviewAutomationVersion: { $ne: 1 } },
      ],
    }, { projection: { _id: 1 } }).sort({ voucherDate: 1, voucherNumber: 1, sourceLineIndex: 1, _id: 1 }).limit(5).toArray();
    // An empty queue is a cheap read, not a background job and status poll.
    if (!rows.length) return Response.json({ results: [] }, { headers: { 'Cache-Control': 'no-store' } });
    const work = async () => {
      if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
      const session = await erpSession();
      const processingDb = await database();
      const results = await processDispatchLines(processingDb, rows.map(row => row._id), {
        actor: { type: 'automatic-review', userId: session?.user?.userId, phone: session?.user?.phone }, autoPost: false, concurrency: 2,
      });
      return Response.json({ results }, { headers: { 'Cache-Control': 'no-store' } });
    };
    const deferred = await backgroundOperation(request, work);
    return deferred || await work();
  } catch (error) { return errorResponse(error); }
}
