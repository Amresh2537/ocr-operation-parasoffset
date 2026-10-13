import { automationAuthorized } from '@/lib/pdf-automation-auth.mjs';
import { runPdfAutomation } from '@/lib/pdf-automation.mjs';
import { database } from '@/lib/mongodb';
import { scanDriveFolder } from '@/lib/scan-drive-folder';
import { extractQueuedPdf } from '@/lib/extract-queued-pdf';
import { recoverStaleExtractions } from '@/lib/extraction-policy';
import { safeDiagnostic } from '@/lib/processing-outcome.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!automationAuthorized(request)) return Response.json({ error: 'Unauthorized trigger.' }, { status: 401 });
  if (process.env.PDF_AUTOMATION_ENABLED !== 'true') return Response.json({ error: 'Background PDF automation is disabled.' }, { status: 503 });
  const stage = new URL(request.url).searchParams.get('stage');
  if (!['scan', 'process'].includes(stage)) return Response.json({ error: 'Use stage=scan or stage=process.' }, { status: 400 });
  try {
    return Response.json(await runPdfAutomation({ db: await database(), stage, scan: scanDriveFolder, extract: extractQueuedPdf, recover: recoverStaleExtractions }));
  } catch (error) {
    return Response.json({ error: safeDiagnostic(error.message) }, { status: 500 });
  }
}
