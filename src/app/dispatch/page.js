import { redirect } from "next/navigation";
import { erpSession, isErpAdminSession } from "@/lib/erp";
import { APP_MODES, canAccessDispatch, selectedMode } from "@/lib/mode";
import DispatchDashboard from "@/components/DispatchDashboard";

export const dynamic = "force-dynamic";

export default async function DispatchPage() {
  const session = await erpSession();
  if (!session) redirect("/");
  if ((await selectedMode()) !== APP_MODES.DISPATCH) redirect("/choose-mode");
  if (!(await canAccessDispatch())) redirect("/choose-mode");
  return <DispatchDashboard user={session.user} admin={await isErpAdminSession(session)} />;
}
