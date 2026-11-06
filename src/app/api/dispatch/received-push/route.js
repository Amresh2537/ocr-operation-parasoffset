import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { receivedPushPreview, receivedPushSnapshot, startReceivedPush, stepReceivedPush, endReceivedPush } from '@/lib/dispatch-received-push';

export const runtime = 'nodejs';
export const maxDuration = 300;

async function pushSession() {
  if (!(await canAccessDispatch())) return null;
  const session = await erpSession();
  return session && await isErpAdminSession(session) ? session : null;
}

export async function GET() {
  if (!(await pushSession())) return Response.json({ error: 'Dispatch administrator access required.' }, { status: 403 });
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const [preview, run] = await Promise.all([receivedPushPreview(db), db.collection('dispatch_push_runs').findOne({ _id: 'received-push' })]);
    const { queue, ...counts } = preview;
    void queue;
    return Response.json({ ...counts, run: receivedPushSnapshot(run) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }).strict(),
  z.object({ action: z.literal('step'), runId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('end'), runId: z.string().uuid() }).strict(),
]);

export async function POST(request) {
  const session = await pushSession();
  if (!session) return Response.json({ error: 'Dispatch administrator access required.' }, { status: 403 });
  try {
    const input = schema.parse(await request.json());
    const db = await database({ ensureIndexes: false, interactive: true });
    const run = input.action === 'start'
      ? await startReceivedPush(db, { userId: String(session.user.userId), type: 'received-push' })
      : input.action === 'end' ? await endReceivedPush(db, input.runId, { userId: String(session.user.userId) }) : await stepReceivedPush(db, input.runId);
    return Response.json({ run }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 400); }
}
