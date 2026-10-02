import Dashboard from "@/components/Dashboard";
import LoginPage from "@/components/LoginPage";
import { erpSession, isErpAdminSession } from "@/lib/erp";
import { redirect } from "next/navigation";
import { APP_MODES, selectedMode } from "@/lib/mode";

export const dynamic = "force-dynamic";

export default async function Home() {
  const session = await erpSession();
  if (!session) return <LoginPage />;
  const mode = await selectedMode();
  if (!mode) redirect("/choose-mode");
  if (mode !== APP_MODES.PDF) redirect("/dispatch");
  return <Dashboard session={{ user: session.user, expiresAt: session.expiresAt, admin: isErpAdminSession(session) }} />;
}
