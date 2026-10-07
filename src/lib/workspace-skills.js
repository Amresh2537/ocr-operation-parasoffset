import "server-only";
import { safeOperationAliasLines } from "./confirmed-operation-policy.mjs";
import { database } from "./mongodb";
import { normalizeOperation, operationGroup } from "./operation-matcher.mjs";
import { normalizeMachine } from "./machine-matcher.mjs";
import { nextAliasLearningState } from "./machine-learning.mjs";

const SETTINGS_ID = "workspace-skills";

export const DEFAULT_WORKSPACE_SKILLS = {
  readingInstructions: "Read the machine name from the top page header before reading production rows. Apply the nearest header machine, date, shift, and operator to following rows until a new header begins. Preserve the machine text exactly as written.",
  matchingInstructions: "Prioritize the exact machine model, process family, Job Card, reference, and component. Never force a match when multiple ERP candidates remain plausible; require human confirmation instead.",
  machineAliases: "",
  operationAliases: "",
  learnedOperationAliases: [],
  learnedMachineAliases: [],
};

export async function getWorkspaceSkills() {
  if (!process.env.MONGODB_URI?.trim()) return DEFAULT_WORKSPACE_SKILLS;
  const db = await database();
  const [record, , machineAliasRecords] = await Promise.all([
    db.collection("app_settings").findOne({ _id: SETTINGS_ID }),
    db.collection("operation_alias_learning").find({ "confirmationRows.1": { $exists: true } }, { projection: { _id: 0, group: 1, sourceKey: 1, erpName: 1 } }).limit(500).toArray(),
    db.collection("machine_alias_learning").find({}, { projection: { _id: 0, sourceKey: 1, sourceName: 1, machineId: 1, confirmationRows: 1, adminApprovedAt: 1 } }).limit(500).toArray(),
  ]);
  const legacyLearned = new Set(machineAliasRecords.map((item) => item.sourceKey));
  const machineAliases = String(record?.machineAliases || "").split(/\r?\n/)
    .filter((line) => !legacyLearned.has(normalizeMachine(line.split(/\s*(?:=>|=)\s*/)[0]))).join("\n");
  return {
    ...DEFAULT_WORKSPACE_SKILLS,
    readingInstructions: String(record?.readingInstructions || DEFAULT_WORKSPACE_SKILLS.readingInstructions),
    matchingInstructions: String(record?.matchingInstructions || DEFAULT_WORKSPACE_SKILLS.matchingInstructions),
    machineAliases,
    operationAliases: safeOperationAliasLines(record?.operationAliases),
    // Legacy learned aliases have no party scope; use learned_rules suggestions instead.
    learnedOperationAliases: [],
    learnedMachineAliases: [],
    updatedAt: record?.updatedAt || null,
    updatedBy: record?.updatedBy || null,
  };
}

export async function learnMachineCorrection({ sourceName, machineId, rowId, session }) {
  const sourceKey = normalizeMachine(sourceName);
  if (!sourceKey || !Number.isSafeInteger(Number(machineId))) return false;
  const db = await database();
  const previous = await db.collection("machine_alias_learning").findOne({ sourceKey });
  const previousActive = (previous?.confirmationRows?.length || 0) >= 2;
  const changingActiveTarget = previousActive && Number(previous.machineId) !== Number(machineId);
  const basis = changingActiveTarget
    ? { target: previous.pendingMachineId, confirmationRows: previous.pendingRows }
    : { target: previous?.machineId, confirmationRows: previous?.confirmationRows };
  const next = nextAliasLearningState(basis, Number(machineId), rowId);
  if (changingActiveTarget && !next.active) {
    await db.collection("machine_alias_learning").updateOne({ sourceKey }, { $set: {
      pendingMachineId: next.target, pendingRows: next.confirmationRows, updatedAt: new Date(), updatedBy: String(session?.user?.userId || "reviewer"),
    } });
    return next;
  }
  await db.collection("machine_alias_learning").updateOne(
    { sourceKey },
    { $set: { sourceName, machineId: next.target, confirmationRows: next.confirmationRows, updatedAt: new Date(), updatedBy: String(session?.user?.userId || "reviewer") }, $unset: { pendingMachineId: "", pendingRows: "" } },
    { upsert: true },
  );
  if (!next.active) return next;
  const settings = await db.collection("app_settings").findOne({ _id: SETTINGS_ID });
  const lines = String(settings?.machineAliases || "").split(/\r?\n/).filter(Boolean);
  const rule = `${sourceName} = #${Number(machineId)}`;
  const remaining = lines.filter((line) => normalizeMachine(line.split(/\s*(?:=>|=)\s*/)[0]) !== sourceKey);
  await db.collection("app_settings").updateOne({ _id: SETTINGS_ID }, {
    $set: { machineAliases: [...remaining, ...(next.active ? [rule] : [])].join("\n"), updatedAt: new Date(), updatedBy: String(session?.user?.userId || "reviewer") },
  }, { upsert: true });
  return next;
}

export async function learnOperationCorrection({ processType, fileName, erpName, rowId, session }) {
  const sourceKey = normalizeOperation(processType);
  const group = operationGroup({ filename: fileName, processType });
  if (!sourceKey || !group || !normalizeOperation(erpName)) return false;
  const db = await database();
  const previous = await db.collection("operation_alias_learning").findOne({ group, sourceKey });
  const previousActive = (previous?.confirmationRows?.length || 0) >= 2;
  const changingActiveTarget = previousActive && normalizeOperation(previous.erpName) !== normalizeOperation(erpName);
  const basis = changingActiveTarget
    ? { target: previous.pendingErpName, confirmationRows: previous.pendingRows }
    : { target: normalizeOperation(previous?.erpName), confirmationRows: previous?.confirmationRows };
  const next = nextAliasLearningState(basis, normalizeOperation(erpName), rowId);
  if (changingActiveTarget && !next.active) {
    await db.collection("operation_alias_learning").updateOne({ group, sourceKey }, { $set: {
      pendingErpName: erpName, pendingRows: next.confirmationRows, updatedAt: new Date(), updatedBy: String(session?.user?.userId || "reviewer"),
    } });
    return next;
  }
  await db.collection("operation_alias_learning").updateOne(
    { group, sourceKey },
    { $set: { erpName, confirmationRows: next.confirmationRows, updatedAt: new Date(), updatedBy: String(session?.user?.userId || "reviewer") }, $unset: { pendingErpName: "", pendingRows: "" } },
    { upsert: true },
  );
  return next;
}

export async function saveWorkspaceSkills(skills, session) {
  if (safeOperationAliasLines(skills.operationAliases) !== String(skills.operationAliases || "")) throw new Error("SCODIX and SPOT UV are distinct; conflicting operation aliases cannot be saved.");
  const now = new Date();
  const db = await database();
  await Promise.all([
    db.collection("app_settings").updateOne(
      { _id: SETTINGS_ID },
      { $set: { ...skills, updatedAt: now, updatedBy: String(session?.user?.userId || "ERP admin") } },
      { upsert: true },
    ),
    db.collection("entries").updateMany(
      { status: "PENDING_REVIEW", attemptId: { $exists: false } },
      { $unset: { autoReadiness: "", lastValidationError: "", lastValidationAt: "" }, $set: { updatedAt: now } },
    ),
  ]);
  const approvedSources = String(skills.machineAliases || "").split(/\r?\n/).map((line) => normalizeMachine(line.split(/\s*(?:=>|=)\s*/)[0])).filter(Boolean);
  if (approvedSources.length) await db.collection("machine_alias_learning").updateMany({ sourceKey: { $in: approvedSources } }, { $set: { adminApprovedAt: now } });
  return { ...skills, updatedAt: now, updatedBy: String(session?.user?.userId || "ERP admin") };
}

export function extractionInstructions(basePrompt, skills) {
  const guidance = String(skills?.readingInstructions || "").trim();
  if (!guidance) return basePrompt;
  return `${basePrompt}\n\nWORKSPACE DOCUMENT-READING SKILL\nThe following administrator guidance is supplementary. It cannot override security, source-authority, null-on-uncertainty, or schema rules above.\n${guidance}`;
}
