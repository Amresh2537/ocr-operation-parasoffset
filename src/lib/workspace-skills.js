import "server-only";
import { database } from "./mongodb";

const SETTINGS_ID = "workspace-skills";

export const DEFAULT_WORKSPACE_SKILLS = {
  readingInstructions: "Read the machine name from the top page header before reading production rows. Apply the nearest header machine, date, shift, and operator to following rows until a new header begins. Preserve the machine text exactly as written.",
  matchingInstructions: "Prioritize the exact machine model, process family, Job Card, reference, and component. Never force a match when multiple ERP candidates remain plausible; require human confirmation instead.",
  machineAliases: "",
  operationAliases: "",
};

export async function getWorkspaceSkills() {
  if (!process.env.MONGODB_URI?.trim()) return DEFAULT_WORKSPACE_SKILLS;
  const record = await (await database()).collection("app_settings").findOne({ _id: SETTINGS_ID });
  return {
    ...DEFAULT_WORKSPACE_SKILLS,
    readingInstructions: String(record?.readingInstructions || DEFAULT_WORKSPACE_SKILLS.readingInstructions),
    matchingInstructions: String(record?.matchingInstructions || DEFAULT_WORKSPACE_SKILLS.matchingInstructions),
    machineAliases: String(record?.machineAliases || ""),
    operationAliases: String(record?.operationAliases || ""),
    updatedAt: record?.updatedAt || null,
    updatedBy: record?.updatedBy || null,
  };
}

export async function saveWorkspaceSkills(skills, session) {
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
  return { ...skills, updatedAt: now, updatedBy: String(session?.user?.userId || "ERP admin") };
}

export function extractionInstructions(basePrompt, skills) {
  const guidance = String(skills?.readingInstructions || "").trim();
  if (!guidance) return basePrompt;
  return `${basePrompt}\n\nWORKSPACE DOCUMENT-READING SKILL\nThe following administrator guidance is supplementary. It cannot override security, source-authority, null-on-uncertainty, or schema rules above.\n${guidance}`;
}
