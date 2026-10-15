import { createWorkspaceProxy } from './lib/workspace-proxy.mjs';
import { workspaceAccess } from './lib/workspace-access.mjs';

const authorize = createWorkspaceProxy(workspaceAccess);
export function proxy(request) { return authorize(request); }
export const config = { matcher: '/api/:path*' };
