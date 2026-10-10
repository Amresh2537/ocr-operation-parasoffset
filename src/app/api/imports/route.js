import { completedSummary, completionProjection, resolveCompletedRows, needsWork } from "@/lib/completed-work.mjs";
import { resolveSavedUserRows } from "@/lib/saved-user-display.mjs";
import { withLearnedSuggestions } from "@/lib/learned-rules.mjs";
import { getAiPublicState } from "@/lib/ai-settings";
import { database } from "@/lib/mongodb";
import { publicConfig } from "@/lib/config";
import { errorResponse } from "@/lib/http";
import { hasGoogleOAuthSession } from "@/lib/google-oauth";
import { erpSession, isErpAdminConfigured, isErpAdminSession } from "@/lib/erp";
import { MAX_EXTRACTION_ATTEMPTS, recoverStaleExtractions } from "@/lib/extraction-policy";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { rowIdentity } from "@/lib/row-identity.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  const entryMode = request ? new URL(request.url).searchParams.get("entries") : null;
  const includeEntries = entryMode !== "none";
  const session = await erpSession();
  if (!session) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  const configured = publicConfig();
  configured.googleConnected = await hasGoogleOAuthSession();
  configured.erpLoggedIn = Boolean(session);
  configured.erpAdmin = isErpAdminSession(session);
  configured.erpAdminConfigured = isErpAdminConfigured();
  configured.driveAuth ||= configured.googleConnected;
  if (!configured.mongodb) return Response.json({ configured, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, failed: 0 } });
  try {
    const ai = await getAiPublicState();
    configured.ai = ai;
    configured.openai = ai.enabled; // Legacy UI extraction gate, now provider-independent.
    configured.model = ai.model;
    const db = await database();
    await recoverStaleExtractions(db);
    const [files, entries, grouped, skills, rules] = await Promise.all([
      db.collection("files").find({}).sort({ updatedAt: -1 }).toArray(),
      // A supplied multi-process register set can contain 150+ physical rows.
      // Return the complete review batch so readiness progress and filters are accurate.
      db.collection("entries").find({}, includeEntries ? {} : { projection: completionProjection }).sort({ createdAt: -1 }).toArray(),
      db.collection("files").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      getWorkspaceSkills(),
      db.collection("learned_rules").find({ active: true }).toArray(),
    ]);
    // Stored saver evidence is enough for the listing. Do not fan out ERP
    // history reads on every navigation or refresh.
    const namedEntries = await resolveSavedUserRows(entries, { db, sessionUser: session.user });
    const resolved = resolveCompletedRows(namedEntries);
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
