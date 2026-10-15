import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession, isErpAdminSession } from '@/lib/erp';
import { groupAiDefaults } from '@/lib/group-ai-policy.mjs';
export const runtime = 'nodejs';
const schema = z.object({ enabled: z.boolean(), threshold: z.number().int().min(50).max(100), dailyLimit: z.number().int().min(0).max(1000), cacheHours: z.number().int().min(1).max(168) }).strict();
export async function GET() {
  try {
    const session = await requireErpSession();
    const db = await database();
    const stored = await db.collection('app_settings').findOne({ _id: 'erp-group-ai' });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const usage = await db.collection('group_ai_daily_usage').findOne({ _id: day });
    return Response.json({ config: schema.parse({ ...groupAiDefaults, ...Object.fromEntries(Object.keys(groupAiDefaults).filter(key => stored?.[key] !== undefined).map(key => [key, stored[key]])) }), usedToday: usage?.used || 0, admin: await isErpAdminSession(session) });
  } catch { return Response.json({ config: { ...groupAiDefaults, enabled: false }, usedToday: null, admin: false }); }
}
export async function POST(request) {
  try {
    const session = await requireErpSession();
    if (!(await isErpAdminSession(session))) return Response.json({ error: 'ERP administrator access required for shared AI settings.' }, { status: 403 });
    const config = schema.parse(await request.json());
    const db = await database();
    await db.collection('app_settings').updateOne({ _id: 'erp-group-ai' }, { $set: { ...config, updatedBy: String(session.user.userId), updatedAt: new Date() } }, { upsert: true });
    return Response.json({ config });
  } catch { return Response.json({ error: 'Group AI settings could not be saved.' }, { status: 400 }); }
}
