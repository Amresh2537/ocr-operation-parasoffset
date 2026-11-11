import { automationAuthorized } from '@/lib/pdf-automation-auth.mjs';
import { database } from '@/lib/mongodb';
import { runHostedDispatchWorkers } from '@/lib/dispatch-received-push';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!automationAuthorized(request)) return Response.json({ error: 'Unauthorized trigger.' }, { status: 401 });
  try {
    const db = await database();
    const results = await runHostedDispatchWorkers(db);
    return Response.json(results, { status: Object.values(results).some(result => result.deferred) ? 503 : 200,
      headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 500); }
}
