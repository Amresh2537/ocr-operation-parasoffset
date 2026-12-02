import { reconcileCompletedWork } from '@/lib/reconcile-completed-work.mjs';
import { workspaceEntryProjection } from "@/lib/entry-projections.mjs";
import { loadWorkspaceEntries } from "@/lib/workspace-entries.mjs";
import { completedSummary, completionProjection, needsWork, resolveCompletedRows } from "@/lib/completed-work.mjs";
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
import { schedulePdfRetention } from '@/lib/pdf-retention-background';

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request) {
  const entryMode = request ? new URL(request.url).searchParams.get("entries") : null;
  const metadataOnly = entryMode === "metadata";
  const queueOnly = entryMode === "queue" || metadataOnly;
  const includeEntries = !queueOnly && entryMode !== "none";
  const deadline = queueOnly ? AbortSignal.timeout(12_000) : null;
  const signal = deadline && request?.signal ? AbortSignal.any([deadline, request.signal]) : deadline || request?.signal;
  const started = performance.now();
  let previous = started;
  const phases = [];
  let retentionDb;
  const mark = name => { const now = performance.now(); phases.push({ name, ms: now - previous }); previous = now; };
  const reply = (body, status = 200) => {
    // Lightweight polling must not launch PDF cleanup and fresh ERP retention
    // checks. Saves still schedule file-specific cleanup; full loads retry it.
    if (status === 200 && retentionDb && !queueOnly) schedulePdfRetention(retentionDb);
    mark('response');
    const total = performance.now() - started;
    if (total > 1000) console.info('[workspace-load]', JSON.stringify({ mode: metadataOnly ? 'metadata' : queueOnly ? 'queue' : includeEntries ? 'full' : 'summary', status, total: Math.round(total), ...Object.fromEntries(phases.map(phase => [phase.name, Math.round(phase.ms)])) }));
    return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'X-Workspace-Loader': 'metadata-v2', 'Server-Timing': [...phases.map(phase => phase.name + ';dur=' + phase.ms.toFixed(1)), 'total;dur=' + total.toFixed(1)].join(', ') } });
  };
  try {
  const session = await erpSession();
  mark('session');
  if (!session) return reply({ error: "Paras ERP login required." }, 401);
  const configured = publicConfig();
  const [googleConnected,erpAdmin] = await Promise.all([hasGoogleOAuthSession({ signal }),isErpAdminSession(session, { signal })]);
  mark('access');
  configured.googleConnected = googleConnected;
  configured.erpLoggedIn = Boolean(session);
  configured.erpAdmin = erpAdmin;
  configured.erpAdminConfigured = isErpAdminConfigured();
  configured.driveAuth ||= configured.googleConnected;
  if (!configured.mongodb) return reply({ configured, files: [], entries: [], stats: { queued: 0, extracting: 0, extracted: 0, failed: 0 } });
    const [ai,db] = await Promise.all([getAiPublicState({ queueOnly, signal }),database({ ensureIndexes: false, interactive: queueOnly })]);
    retentionDb = db;
    mark('connection');
    configured.ai = ai;
    configured.openai = ai.enabled; // Legacy UI extraction gate, now provider-independent.
    configured.model = ai.model;
    const [driveSources,automation] = await Promise.all([
      queueOnly && !metadataOnly ? [] : db.collection('pdf_automation_sources').find({}, { projection: { _id: 1 }, signal, maxTimeMS: 5000 }).toArray(),
      db.collection('app_settings').findOne({ _id: 'pdf-automation' }, { projection: { _id: 0, scan: 1, process: 1 }, signal, maxTimeMS: 5000 }),
      queueOnly ? undefined : recoverStaleExtractions(db),
    ]);
    mark('configuration');
    if (!queueOnly || metadataOnly) configured.driveFolders = driveSources.map(source=>source._id);
    configured.pdfAutomationEnabled = process.env.PDF_AUTOMATION_ENABLED === 'true';
    configured.pdfAutomation = automation;
    const filesPromise = db.collection("files").find({}, { signal, maxTimeMS: 5000 }).sort({ updatedAt: -1 }).toArray();
    // Queue ticks must not scan every production row or load review guidance.
    if (queueOnly) {
      const [initialFiles, skills] = await Promise.all([filesPromise, metadataOnly ? getWorkspaceSkills({ signal }) : undefined]);
      let files = initialFiles;
      mark('files');
      if (!metadataOnly && files.some(file => file.status === 'EXTRACTING' && new Date(file.updatedAt).getTime() < Date.now() - EXTRACTION_STALE_AFTER_MS)) {
        await recoverStaleExtractions(db);
        files = await db.collection('files').find({}).sort({ updatedAt: -1 }).toArray();
      }
      const counts = {};
      for (const file of files) counts[file.status] = (counts[file.status] || 0) + 1;
      return reply({ configured: { ...configured, maxExtractionAttempts: MAX_EXTRACTION_ATTEMPTS },
        ...(metadataOnly ? { skills } : {}),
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
    mark('entries');
    const namedEntries = await resolveSavedUserRows(entries, { db, sessionUser: session.user });
    const resolved = includeEntries ? await reconcileCompletedWork(db, namedEntries) : resolveCompletedRows(namedEntries);
    mark('reconcile');
    const visibleEntries = includeEntries ? (entryMode === "work" ? resolved.filter(needsWork) : resolved) : [];
    const entryStats = { review: resolved.filter(row => needsWork(row) && (!row.status || row.status === "PENDING_REVIEW")).length,
      saved: completedSummary(resolved).count, total: resolved.length };
    const counts = Object.fromEntries(grouped.map((row) => [row._id, row.count]));
    return reply({
      configured: { ...configured, maxExtractionAttempts: MAX_EXTRACTION_ATTEMPTS },
      skills,
      files: files.map(({ _id, ...file }) => ({ id: _id.toString(), ...file })),
      entryStats, completed: completedSummary(resolved),
      entries: visibleEntries.map(entry => withLearnedSuggestions(entry, rules)).map(({ _id, fileId, ...entry }) => ({ id: _id.toString(), fileId: fileId.toString(), ...entry, rowId: entry.rowId || rowIdentity({ ...entry, fileId }) })),
      stats: { queued: counts.QUEUED || 0, extracting: counts.EXTRACTING || 0, extracted: counts.EXTRACTED || 0, duplicate: counts.DUPLICATE || 0, partial: counts.PARTIAL || 0, failed: counts.FAILED || 0 },
    });
  } catch (error) {
    if (deadline?.aborted && !request?.signal?.aborted) {
      const response = errorResponse(Object.assign(new Error('Database read deadline reached.'), { name: 'MongoNetworkTimeoutError' }));
      response.headers.set('X-Workspace-Loader', 'metadata-v2');
      return response;
    }
    return errorResponse(error);
  }
}
