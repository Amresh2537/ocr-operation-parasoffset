import { after } from 'next/server';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession, erpRequest } from '@/lib/erp';
import { createSaveQueue } from '@/lib/save-queue.mjs';
import { saveApprovedEntry, pdfWriteMode, recordSkippedSave } from '@/lib/pdf-save';
import { liveModeEnabled, LIVE_MODE_OFF } from '@/lib/write-mode.mjs';
import { processAutomaticGroup } from '@/lib/automatic-group.mjs';
import { discoverJobCards, scopeCardOperations } from '@/lib/job-card-match.mjs';
import { assessCanonicalEntry } from '@/lib/erp-entry';
import { matchingSkills } from '@/lib/learned-rules-store';
import { getWorkspaceSkills } from '@/lib/workspace-skills';
import { mapCandidates, semanticKey } from '@/lib/erp-mapping';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({ key: z.string().min(1).max(2000), excludeIds: z.array(z.string().max(24)).max(10000).default([]) });
export async function POST(request) {
  try {
    const session = await requireErpSession();
    if (!liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    const { key, excludeIds } = schema.parse(await request.json());
    const db = await database();
    const skills = await getWorkspaceSkills();
    const queue = createSaveQueue({ db, actor: session.user.userId,
      save: (id, options) => saveApprovedEntry(id, { ...options, authenticatedSession: session }),
      recordSkipped: (id, failure) => recordSkippedSave(db, id, { ...failure, actor: String(session.user.userId) }),
    });
    const result = await processAutomaticGroup({ db, queue, key, excludeIds, actor: { id: session.user.userId, name: session.user.name || session.user.username },
      read: path => erpRequest('GET', path), discover: discoverJobCards, skillsFor: row => matchingSkills(row, skills),
      mapCandidates, scopeOperations: scopeCardOperations, assess: assessCanonicalEntry, semanticKey,
    });
    if (result.queued) after(async () => {
      try { await queue.drain(); }
      catch { console.error(JSON.stringify({ event: 'group_worker_interrupted', stage: 'save', recovery: 'resume' })); }
    });
    return Response.json(result, { status: 202 });
  } catch (error) { return errorResponse(error, 400); }
}
