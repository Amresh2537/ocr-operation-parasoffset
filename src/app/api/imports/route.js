import { resolveSavedUserRows } from "@/lib/saved-user-display.mjs";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";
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
  const includeEntries = !request || new URL(request.url).searchParams.get("entries") !== "none";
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
      includeEntries ? db.collection("entries").find({}).sort({ createdAt: -1 }).toArray() : Promise.resolve([]),
      db.collection("files").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      getWorkspaceSkills(),
      db.collection("learned_rules").find({ active: true }).toArray(),
    ]);
    const namedEntries = await resolveSavedUserRows(entries, { db, sessionUser: session.user, readOperation: pdfErpMasterRequest });
    const counts = Object.fromEntries(grouped.map((row) => [row._id, row.count]));
    return Response.json({
      configured: { ...configured, maxExtractionAttempts: MAX_EXTRACTION_ATTEMPTS },
      skills,
      files: files.map(({ _id, ...file }) => ({ id: _id.toString(), ...file })),
      entries: namedEntries.map(entry => withLearnedSuggestions(entry, rules)).map(({ _id, fileId, ...entry }) => ({ id: _id.toString(), fileId: fileId.toString(), ...entry, rowId: entry.rowId || rowIdentity({ ...entry, fileId }) })),
      stats: { queued: counts.QUEUED || 0, extracting: counts.EXTRACTING || 0, extracted: counts.EXTRACTED || 0, duplicate: counts.DUPLICATE || 0, failed: counts.FAILED || 0 },
    });
  } catch (error) { return errorResponse(error); }
}
