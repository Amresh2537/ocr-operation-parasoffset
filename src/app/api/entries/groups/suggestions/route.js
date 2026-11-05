import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { pdfErpMasterRequest } from '@/lib/pdf-erp-cache';
import { requireAiConnection } from '@/lib/ai-settings';
import { groupAiDefaults } from '@/lib/group-ai-policy.mjs';
import { runGroupAi } from '@/lib/group-ai-service.mjs';
import { loadGroupAiContext } from '@/lib/group-ai-context';
import { generateGroupAi } from '@/lib/group-ai-generation';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request) {
  try {
    await requireErpSession();
    const { key } = z.object({ key: z.string().min(1).max(2000) }).parse(await request.json());
    // Suggestion cache/budget locks use Mongo's built-in unique _id index.
    // Keep their small reads out of the full-history/background transfer pool.
    const db = await database({ ensureIndexes: false, interactive: true });
    const config = { ...groupAiDefaults, ...(await db.collection('app_settings').findOne({ _id: 'erp-group-ai' })) };
    let connection;
    const result = await runGroupAi({ db, key, config,
      loadContext: async () => { connection = await requireAiConnection(); return loadGroupAiContext({ db, key, read: pdfErpMasterRequest, model: `${connection.provider}:${connection.model}` }); },
      generate: input => generateGroupAi(connection, input),
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ status: 'UNAVAILABLE', message: 'Suggestions unavailable. Continue manual ERP review.' }); }
}
