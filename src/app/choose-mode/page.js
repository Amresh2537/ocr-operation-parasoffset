import { redirect } from "next/navigation";
import { erpSession } from "@/lib/erp";
import { selectedMode, APP_MODES } from "@/lib/mode";
import ModeSelector from "@/components/ModeSelector";

export const dynamic = "force-dynamic";

export default async function ChooseModePage() {
  const session = await erpSession();
  if (!session) redirect("/");
  const mode = await selectedMode();
  if (mode === APP_MODES.PDF) redirect("/");
  if (mode === APP_MODES.DISPATCH) redirect("/dispatch");
  return <ModeSelector phone={session.user.phone} />;
}
