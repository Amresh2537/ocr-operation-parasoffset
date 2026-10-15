import { redirect } from 'next/navigation';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { APP_MODES, selectedMode, canAccessWorkspace } from '@/lib/mode';
import PlateDashboard from '@/components/PlateDashboard';
export const dynamic = 'force-dynamic';
export default async function PlatesPage({ searchParams }) {
  const session = await erpSession();
  if (!session) redirect('/');
  if ((await selectedMode()) !== APP_MODES.PLATES) redirect('/choose-mode');
  if (!await canAccessWorkspace(APP_MODES.PLATES, session)) redirect('/choose-mode');
  const query = await searchParams;
  const view = ['registers', 'saved', 'tally', 'connections'].includes(query?.view) ? query.view : 'registers';
  return <PlateDashboard view={view} session={{ user: session.user, admin: await isErpAdminSession(session) }} />;
}
