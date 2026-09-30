import Dashboard from "@/components/Dashboard";
import LoginPage from "@/components/LoginPage";
import { hasErpSession } from "@/lib/erp";
import { redirect } from "next/navigation";
import { APP_MODES, selectedMode } from "@/lib/mode";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (!(await hasErpSession())) return <LoginPage />;
  const mode = await selectedMode();
  if (!mode) redirect("/choose-mode");
  if (mode !== APP_MODES.PDF) redirect("/dispatch");
  return <Dashboard />;
}
