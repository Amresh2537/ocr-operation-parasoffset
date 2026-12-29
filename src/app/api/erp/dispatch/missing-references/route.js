import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { automationAuthorized } from '@/lib/pdf-automation-auth.mjs';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { missingReferencesInput, missingReferencesFilter, missingReferencesProjection, missingReferenceItem } from '@/lib/dispatch-missing-references-api.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = { 'Cache-Control': 'no-store' };
const json = (body, status = 200) => Response.json(body, { status, headers });

export async function GET(request) {
  const secret = process.env.DISPATCH_REPORT_API_KEY;
  if (!secret || secret.length < 32) return json({ error: 'Report API is not configured.' }, 503);
  if (!automationAuthorized(request, secret)) return Response.json({ error: 'Valid bearer API key required.' }, {
    status: 401, headers: { ...headers, 'WWW-Authenticate': 'Bearer' },
  });
  let options;
  try { options = missingReferencesInput(new URL(request.url).searchParams); }
  catch (error) { return json({ error: error.message }, 400); }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45000)]);
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const rows = await scheduleMongoRead(() => db.collection('dispatch_lines').find(
      missingReferencesFilter(options, options.cursor ? new ObjectId(options.cursor) : null),
      { projection: missingReferencesProjection, maxTimeMS: 20000, signal },
    ).sort({ _id: 1 }).limit(options.limit + 1).toArray(), { priority: 'export', signal });
    const hasMore = rows.length > options.limit, page = rows.slice(0, options.limit);
    return json({ data: page.map(missingReferenceItem), count: page.length, has_more: hasMore,
      next_cursor: hasMore ? String(page.at(-1)._id) : null, generated_at: new Date().toISOString(),
      source: 'imported_documents', reference_basis: 'source_document', item_scope: 'main_items',
    });
  } catch (error) {
    const timeout = signal.aborted || error.code === 50 || error.name === 'MongoOperationTimeoutError';
    // Database errors must not disclose connection strings or credentials.
    console.error(JSON.stringify({ event: 'missing_references_api_error', name: error.name, code: error.code }));
    return json({ error: timeout ? 'Report timed out. Reduce the date range or limit and retry.' : 'Report temporarily unavailable. Retry later.' }, timeout ? 504 : 503);
  }
}
