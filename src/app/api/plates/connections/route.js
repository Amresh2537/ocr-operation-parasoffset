import { requireErpSession, isErpAdminSession, isErpAdminConfigured } from '@/lib/erp';
import { publicConfig } from '@/lib/config';
import { getAiPublicState } from '@/lib/ai-settings';
import { hasGoogleOAuthSession } from '@/lib/google-oauth';
import { plateWritesEnabled } from '@/lib/plate-save';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const session = await requireErpSession();
    const config = publicConfig();
    const [ai, googleConnected, erpAdmin] = await Promise.all([getAiPublicState(), hasGoogleOAuthSession(), isErpAdminSession(session)]);
    return Response.json({ configured: {
      ai, googleConnected, driveAuth: config.driveAuth || googleConnected, googleOAuth: config.googleOAuth,
      erpAuth: config.erpAuth, erpAdmin, erpAdminConfigured: isErpAdminConfigured(),
      plateWritesEnabled: plateWritesEnabled(),
    } }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 503); }
}
