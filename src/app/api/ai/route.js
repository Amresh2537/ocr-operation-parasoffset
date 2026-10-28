import { z } from 'zod';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { getAiPublicState, updateAiSettings, aiUsageReport } from '@/lib/ai-settings';
import { database } from '@/lib/mongodb';
import { saveTokenBudget } from '@/lib/ai-token-budget.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const inputSchema = z.union([
  z.object({ action: z.literal('budget'), tokenLimit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable() }).strict(),
  z.object({ action: z.enum(['connect', 'disconnect', 'test', 'select']), provider: z.enum(['openai', 'anthropic']),
    apiKey: z.string().trim().max(1000).optional(), model: z.string().trim().max(200).optional() }).strict(),
]);
export async function GET(request) {
  const session = await erpSession();
  if (!session) return Response.json({ error: 'Paras ERP login required.' }, { status: 401 });
  try {
    const includeUsage = !request || new URL(request.url).searchParams.get('usage') !== '0';
    const [ai, usage] = await Promise.all([getAiPublicState(), includeUsage && (await isErpAdminSession(session)) ? aiUsageReport() : null]);
    return Response.json({ ai, ...(usage ? { usage } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ error: 'AI connection settings could not be loaded.' }, { status: 503 }); }
}
export async function POST(request) {
  const session = await erpSession();
  if (!session) return Response.json({ error: 'Paras ERP login required.' }, { status: 401 });
  if (!(await isErpAdminSession(session))) return Response.json({ error: 'ERP administrator access required.' }, { status: 403 });
  try {
    const parsed = inputSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: 'Invalid AI connection request.' }, { status: 400 });
    if (parsed.data.action === 'budget') {
      await saveTokenBudget(await database(), parsed.data.tokenLimit, session.user?.userId);
      return Response.json({ ai: await getAiPublicState(), message: parsed.data.tokenLimit === null ? 'Token limit removed. AI usage is unlimited.' : 'Shared AI token limit saved.' });
    }
    const ai = await updateAiSettings(parsed.data, session);
    const message = parsed.data.action === 'disconnect' ? 'Provider disconnected. Further extraction calls are blocked; an in-flight call may finish.'
      : parsed.data.action === 'select' ? 'Extraction provider and model saved.' : 'Key access verified and available models refreshed. No generation tokens used.';
    return Response.json({ ai, message });
  } catch (error) { return Response.json({ error: String(error.message || 'AI connection action failed.') }, { status: 400 }); }
}
