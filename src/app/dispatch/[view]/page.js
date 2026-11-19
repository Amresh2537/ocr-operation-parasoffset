import { notFound, redirect } from 'next/navigation';
import { dispatchViewPaths, dispatchViewForPath } from '@/lib/dispatch-navigation.mjs';
import { erpSession, isErpAdminSession } from '@/lib/erp';

export const dynamic = 'force-dynamic';

export default async function DispatchViewPage({ params }) {
  const { view } = await params;
  if (view === 'review-queue') redirect(dispatchViewPaths.entries);
  const path = `/dispatch/${view}`;
  if (!Object.values(dispatchViewPaths).includes(path)) notFound();
  if (['setup', 'fetch-history', 'mcp-connectors'].includes(dispatchViewForPath(path)) && !await isErpAdminSession(await erpSession())) redirect(dispatchViewPaths.daily);
  return null;
}
