import LoginPage from "@/components/LoginPage";
import { erpSession } from "@/lib/erp";
import { redirect } from "next/navigation";
import { APP_MODES, selectedMode, canAccessWorkspace } from "@/lib/mode";

export const dynamic = "force-dynamic";

export default async function Home() {
  const session = await erpSession();
  if (!session) return <LoginPage />;
  const mode = await selectedMode();
  if (!mode || !await canAccessWorkspace(mode, session)) redirect("/choose-mode");
  if (mode === APP_MODES.PLATES) redirect("/plates");
  if (mode !== APP_MODES.PDF) redirect("/dispatch");
  redirect('/pdf/overview');
}
