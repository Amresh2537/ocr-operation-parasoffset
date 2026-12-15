import { canAccessDispatch } from '@/lib/mode';
import { listDispatchTransactions } from '@/lib/dispatch-erp-client';
import { dispatchUsageReferences, dispatchReferenceUsage } from '@/lib/dispatch-reference-usage.mjs';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const input = Object.fromEntries(['challanNo', 'dnNo', 'linkedDnNos'].map(field => [field, params.get(field) || '']));
    const references = dispatchUsageReferences(input);
    if (Object.values(input).some(value => value.length > 2000) || references.length > 20)
      return Response.json({ error: 'Check up to 20 challan/DN references at a time.' }, { status: 400 });
    // Search all jobs/buyers and both direct and linked DN fields. Filtered ERP
    // searches can omit usage in multi-reference fields; never imply absence
    // from a partial list. Pagination failures propagate to the caller.
    let transactions = [];
    if (references.length) {
      for (let attempt = 0; ; attempt++) {
        try {
          transactions = await listDispatchTransactions({}, { signal: request.signal });
          break;
        } catch (error) {
          // Concurrent ERP posting can change the total between pages. Start
          // one fresh scan; never combine pages from different attempts.
          if (error.code !== 'ERP_LIST_INCOMPLETE' || error.paginationRetried || attempt >= 1 || request.signal.aborted) throw error;
        }
      }
    }
    return Response.json({ references: dispatchReferenceUsage(references, transactions) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
