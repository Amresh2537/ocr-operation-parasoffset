import { automationAuthorized } from '@/lib/pdf-automation-auth.mjs';
import { plateAutomationEnabled } from '@/lib/plate-automation.mjs';
import { automatePlates } from '@/lib/plate-automation-service';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 300;
export const dynamic = 'force-dynamic';
export async function GET(request) {
  if (!automationAuthorized(request)) return Response.json({ error: 'Unauthorized trigger.' }, { status: 401 });
  if (!plateAutomationEnabled()) return Response.json({ error: 'Background plate automation is disabled.' }, { status: 503 });
  const stage = new URL(request.url).searchParams.get('stage');
  if (!['scan', 'process'].includes(stage)) return Response.json({ error: 'Use stage=scan or stage=process.' }, { status: 400 });
  try { return Response.json(await automatePlates({ stage })); }
  catch (error) { return errorResponse(error, 500); }
}
