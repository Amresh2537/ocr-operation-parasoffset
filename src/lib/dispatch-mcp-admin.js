import { erpSession } from './erp.js';
import { workspaceAccess } from './workspace-access.mjs';
import { mcpError } from './dispatch-mcp-auth.mjs';

export async function dispatchMcpOwnerAllowed(owner, db) {
  const access = await workspaceAccess({ user: owner }, { db });
  return access.admin && access.modes.includes('dispatch');
}
export async function requireDispatchMcpAdmin(db) {
  const session = await erpSession();
  if (!session || !await dispatchMcpOwnerAllowed(session.user, db)) throw mcpError('Dispatch administrator access required.', 403);
  return session.user;
}
