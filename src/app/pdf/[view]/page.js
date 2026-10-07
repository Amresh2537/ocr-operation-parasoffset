import Dashboard from '@/components/Dashboard';
import LoginPage from '@/components/LoginPage';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { APP_MODES, selectedMode } from '@/lib/mode';
import { pdfViewPaths } from '@/lib/pdf-navigation.mjs';
import { notFound, redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function PdfPage({ params }) {
  const { view } = await params;
  if (!Object.values(pdfViewPaths).includes(`/pdf/${view}`)) notFound();
  const session = await erpSession();
  if (!session) return <LoginPage />;
  const mode = await selectedMode();
  if (!mode) redirect('/choose-mode');
  if (mode !== APP_MODES.PDF) redirect('/dispatch');
  return <Dashboard session={{ user: session.user, expiresAt: session.expiresAt, admin: isErpAdminSession(session) }} />;
}
