import { canonicalIndianPhone } from './phone.mjs';

export const WORKSPACE_MODES = ['pdf', 'plates', 'dispatch'];
export const WORKSPACE_LABELS = { pdf: 'PDF Extraction', plates: 'Plate Processing', dispatch: 'Dispatch Reconciliation' };
const values = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);

export function bootstrapAdministrator(user, env = process.env) {
  if (!user) return false;
  const phone = canonicalIndianPhone(user.phone);
  return Boolean(phone && values(env.ERP_ADMIN_PHONES).some(value => canonicalIndianPhone(value) === phone))
    || values(env.ERP_ADMIN_USER_IDS).includes(String(user.userId || user.id));
}

export function effectiveWorkspaceAccess(user, record, env = process.env) {
  const owner = bootstrapAdministrator(user, env);
  const enabled = owner || record?.enabled === true;
  const admin = owner || enabled && record?.admin === true;
  const assignedModes = admin ? [...WORKSPACE_MODES] : enabled ? WORKSPACE_MODES.filter(mode => record?.modes?.includes(mode)) : [];
  const modes = assignedModes.filter(mode => mode !== 'dispatch' || String(env.DISPATCH_ENABLED).toLowerCase() === 'true');
  return { enabled, admin, owner, modes, assignedModes };
}

export function requiredWorkspace(pathname) {
  if (pathname === '/api/plates' || pathname.startsWith('/api/plates/')) return 'plates';
  if (pathname === '/api/dispatch' || pathname.startsWith('/api/dispatch/')) return 'dispatch';
  if (['/api/imports', '/api/entries', '/api/drive', '/api/learned-rules', '/api/workspace-skills'].some(path => pathname === path || pathname.startsWith(`${path}/`))) return 'pdf';
  return null;
}

export function workspaceRequestAllowed(pathname, method, access) {
  if (pathname === '/api/mode' || pathname === '/api/access') return true;
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/') || pathname.startsWith('/api/auth/google')) return access.admin;
  if (pathname === '/api/ai' && !['GET', 'HEAD'].includes(method)) return access.admin;
  const workspace = requiredWorkspace(pathname);
  return workspace ? access.modes.includes(workspace) : access.admin || access.modes.length > 0;
}
