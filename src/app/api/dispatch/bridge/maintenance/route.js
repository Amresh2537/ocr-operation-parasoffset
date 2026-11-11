import { authenticateBridgeRequest, companyKey } from "@/lib/dispatch-bridge";
import { database } from "@/lib/mongodb";
import { runDispatchMaintenance } from "@/lib/dispatch-processing";
import { runAutomaticReceivedPush } from "@/lib/dispatch-received-push";
import { errorResponse } from "@/lib/http";
import { scheduleReceivedProcessing } from '@/lib/dispatch-hosted-worker';

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request) {
  if (!authenticateBridgeRequest(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  try {
    const params = new URL(request.url).searchParams;
    const mode = params.get('mode') || 'LIVE';
    const bridgeId = params.get('bridgeId');
    const company = params.get('company');
    const automatic = params.get('automatic') === '1';
    if (!['LIVE', 'BACKFILL', 'RECONCILIATION'].includes(mode) || (bridgeId && bridgeId.length > 200) || (company && company.length > 500)) {
      return Response.json({ error: 'Invalid dispatch maintenance mode or scope.' }, { status: 400 });
    }
    if (automatic && (!bridgeId || bridgeId.length > 200 || !company || company.length > 500)) {
      return Response.json({ error: 'A bridge and company scope are required for automatic processing.' }, { status: 400 });
    }
    const configuredCompany = companyKey(process.env.TALLY_COMPANY_NAME);
    if (company && configuredCompany && companyKey(company) !== configuredCompany) {
      return Response.json({ error: 'The bridge company does not match TALLY_COMPANY_NAME.' }, { status: 409 });
    }
    const scopedCompany = companyKey(company) || configuredCompany;
    if (!scopedCompany) return Response.json({ error: 'A company scope or configured TALLY_COMPANY_NAME is required for maintenance.' }, { status: 400 });
    const scope = { ...(bridgeId ? { bridgeId } : {}), companyKey: scopedCompany,
      ...(mode === 'LIVE' ? { syncMode: 'LIVE' } : mode === 'BACKFILL' ? { syncMode: { $ne: 'LIVE' } } : {}) };
    const db = await database();
    scheduleReceivedProcessing(db);
    let result;
    if (mode === 'BACKFILL' && automatic) {
      const verification = await runDispatchMaintenance(db, { limit: 6, scope, evaluate: false, allowPost: false });
      result = { ...await runAutomaticReceivedPush(db, { ...scope, syncMode: 'BACKFILL', reportOnly: false }), verified: verification.verified };
    } else result = await runDispatchMaintenance(db, { limit: 12, scope, allowPost: mode === 'LIVE' && (!bridgeId || automatic) });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
