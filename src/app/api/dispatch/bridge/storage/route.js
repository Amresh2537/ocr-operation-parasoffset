import { createHash } from 'node:crypto';
import { authenticateBridgeRequest } from '@/lib/dispatch-bridge';
import { database } from '@/lib/mongodb';
import { compressDispatchXml, expandDispatchXml, dispatchCompressionEnabled } from '@/lib/dispatch-source-compression.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!authenticateBridgeRequest(request)) return Response.json({ error: 'Invalid Tally bridge token.' }, { status: 401 });
  const db = await database({ ensureIndexes: false });
  const sample = `<VOUCHER>${'<SOURCE>compression readiness</SOURCE>'.repeat(100)}</VOUCHER>`;
  return Response.json({ format: 'dispatch-gzip-v1', database: db.databaseName, writersEnabled: dispatchCompressionEnabled(),
    proof: createHash('sha256').update(expandDispatchXml(compressDispatchXml(sample))).digest('hex') },
  { headers: { 'Cache-Control': 'no-store' } });
}
