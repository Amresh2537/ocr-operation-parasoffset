import { redirect } from "next/navigation";
import { erpSession } from "@/lib/erp";
import ModeSelector from "@/components/ModeSelector";

export const dynamic = "force-dynamic";

export default async function ChooseModePage() {
  const session = await erpSession();
  if (!session) redirect("/");
  return <ModeSelector phone={session.user.phone} />;
}
