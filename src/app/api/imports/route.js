import { reconcileCompletedWork } from '@/lib/reconcile-completed-work.mjs';
import { workspaceEntryProjection } from "@/lib/entry-projections.mjs";
import { loadWorkspaceEntries } from "@/lib/workspace-entries.mjs";
import { completedSummary, completionProjection, needsWork } from "@/lib/completed-work.mjs";
import { resolveSavedUserRows } from "@/lib/saved-user-display.mjs";
import { withLearnedSuggestions } from "@/lib/learned-rules.mjs";
import { getAiPublicState } from "@/lib/ai-settings";
import { database } from "@/lib/mongodb";
import { publicConfig } from "@/lib/config";
import { errorResponse } from "@/lib/http";
import { hasGoogleOAuthSession } from "@/lib/google-oauth";
import { erpSession, isErpAdminConfigured, isErpAdminSession } from "@/lib/erp";
import { MAX_EXTRACTION_ATTEMPTS, EXTRACTION_STALE_AFTER_MS, recoverStaleExtractions } from "@/lib/extraction-policy";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { rowIdentity } from "@/lib/row-identity.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  const entryMode = request ? new URL(request.url).searchParams.get("entries") : null;
  const queueOnly = entryMode === "queue";
  const includeEntries = !queueOnly && entryMode !== "none";
  const session = await erpSession();
  if (!session) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  const configured = publicConfig();
  const [googleConnected,erpAdmin] = await Promise.all([hasGoogleOAuthSession(),isErpAdminSession(session)]);
  configured.googleConnected = googleConnected;
  configured.erpLoggedIn = Boolean(session);
  configured.erpAdmin = erpAdmin;
  configured.erpAdminConfigured = isErpAdminConfigured();
  configured.driveAuth ||= configured.googleConnected;
  if (!configured.mongodb) return Response.json({ configured, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, failed: 0 } });
  try {
    const [ai,db] = await Promise.all([getAiPublicState({ queueOnly }),database({ ensureIndexes: false, interactive: queueOnly })]);
    configured.ai = ai;
    configured.openai = ai.enabled; // Legacy UI extraction gate, now provider-independent.
    configured.model = ai.model;
    const [driveSources,automation] = await Promise.all([
      queueOnly ? [] : db.collection('pdf_automation_sources').find({}, { projection: { _id: 1 } }).toArray(),
      db.collection('app_settings').findOne({ _id: 'pdf-automation' }, { projection: { _id: 0, scan: 1, process: 1 } }),
      queueOnly ? undefined : recoverStaleExtractions(db),
    ]);
    if (!queueOnly) configured.driveFolders = driveSources.map(source=>source._id);
    configured.pdfAutomationEnabled = process.env.PDF_AUTOMATION_ENABLED === 'true';
    configured.pdfAutomation = automation;
    const filesPromise = db.collection("files").find({}).sort({ updatedAt: -1 }).toArray();
    // Queue ticks must not scan every production row or load review guidance.
    if (queueOnly) {
      let files = await filesPromise;
      if (files.some(file => file.status === 'EXTRACTING' && new Date(file.updatedAt).getTime() < Date.now() - EXTRACTION_STALE_AFTER_MS)) {
        await recoverStaleExtractions(db);
        files = await db.collection('files').find({}).sort({ updatedAt: -1 }).toArray();
      }
      const counts = {};
      for (const file of files) counts[file.status] = (counts[file.status] || 0) + 1;
      return Response.json({ configured: { ...configured, maxExtractionAttempts: MAX_EXTRACTION_ATTEMPTS },
        files: files.map(({ _id, ...file }) => ({ id: _id.toString(), ...file })),
        stats: { queued: counts.QUEUED || 0, extracting: counts.EXTRACTING || 0, extracted: counts.EXTRACTED || 0, duplicate: counts.DUPLICATE || 0, partial: counts.PARTIAL || 0, failed: counts.FAILED || 0 },
      });
    }
    const [files, entries, grouped, skills, rules] = await Promise.all([
      filesPromise,
      // A supplied multi-process register set can contain 150+ physical rows.
      // Return the complete review batch so readiness progress and filters are accurate.
      includeEntries ? loadWorkspaceEntries(db.collection("entries"), workspaceEntryProjection, { signal: request?.signal })
        : loadWorkspaceEntries(db.collection("entries"), completionProjection, { signal: request?.signal }),
      filesPromise.then(files => {
        const counts = new Map();
        for (const file of files) counts.set(file.status, (counts.get(file.status) || 0) + 1);
        return [...counts].map(([_id, count]) => ({ _id, count }));
      }),
      getWorkspaceSkills(),
      includeEntries ? db.collection("learned_rules").find({ active: true }).toArray() : [],
    ]);
    // Stored saver evidence is enough for the listing. Do not fan out ERP
    // history reads on every navigation or refresh.
    const namedEntries = await resolveSavedUserRows(entries, { db, sessionUser: session.user });
    const resolved = await reconcileCompletedWork(db, namedEntries);
    const visibleEntries = includeEntries ? (entryMode === "work" ? resolved.filter(needsWork) : resolved) : [];
    const entryStats = { review: resolved.filter(row => needsWork(row) && (!row.status || row.status === "PENDING_REVIEW")).length,
      saved: completedSummary(resolved).count, total: resolved.length };
    const counts = Object.fromEntries(grouped.map((row) => [row._id, row.count]));
    return Response.json({
      configured: { ...configured, maxExtractionAttempts: MAX_EXTRACTION_ATTEMPTS },
      skills,
      files: files.map(({ _id, ...file }) => ({ id: _id.toString(), ...file })),
      entryStats, completed: completedSummary(resolved),
      entries: visibleEntries.map(entry => withLearnedSuggestions(entry, rules)).map(({ _id, fileId, ...entry }) => ({ id: _id.toString(), fileId: fileId.toString(), ...entry, rowId: entry.rowId || rowIdentity({ ...entry, fileId }) })),
      stats: { queued: counts.QUEUED || 0, extracting: counts.EXTRACTING || 0, extracted: counts.EXTRACTED || 0, duplicate: counts.DUPLICATE || 0, partial: counts.PARTIAL || 0, failed: counts.FAILED || 0 },
    });
  } catch (error) { return errorResponse(error); }
}
