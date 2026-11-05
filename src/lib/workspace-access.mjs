import { canonicalIndianPhone } from './phone.mjs';
import { bootstrapAdministrator, effectiveWorkspaceAccess } from './workspace-access-rules.mjs';

export async function workspaceAccess(session, { db, env = process.env, signal } = {}) {
  if (!session?.user) return effectiveWorkspaceAccess(null, null, env);
  // Configured owners retain recovery access. All other grants are re-read on
  // every request, never trusted from a mode cookie or long-lived login token.
  if (bootstrapAdministrator(session.user, env)) return effectiveWorkspaceAccess(session.user, null, env);
  db ||= await (await import('./mongodb.js')).database({ ensureIndexes: false, interactive: true });
  const record = await db.collection('workspace_access').findOne({ _id: canonicalIndianPhone(session.user.phone) }, { maxTimeMS: 5000, signal: signal || AbortSignal.timeout(8000) });
  return effectiveWorkspaceAccess(session.user, record, env);
}
