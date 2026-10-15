import Dashboard from '@/components/Dashboard';
import LoginPage from '@/components/LoginPage';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { APP_MODES, selectedMode, canAccessWorkspace } from '@/lib/mode';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

// Keep the workspace mounted above [view], including router navigation and
// browser Back/Forward. Per-tab pages only validate their route names.
export default async function PdfLayout({ children }) {
  const session = await erpSession();
  if (!session) return <LoginPage />;
  const mode = await selectedMode();
  if (mode !== APP_MODES.PDF || !await canAccessWorkspace(APP_MODES.PDF, session)) redirect('/choose-mode');
  return <>{children}<Dashboard session={{ user: session.user, expiresAt: session.expiresAt, admin: await isErpAdminSession(session) }} /></>;
}
