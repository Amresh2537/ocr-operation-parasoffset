import { redirect } from 'next/navigation';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import UserAccessAdmin from '@/components/UserAccessAdmin';

export const dynamic = 'force-dynamic';
export default async function UserAccessPage() {
  const session = await erpSession();
  if (!session) redirect('/');
  if (!await isErpAdminSession(session)) redirect('/choose-mode');
  return <UserAccessAdmin />;
}
