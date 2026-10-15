import { redirect } from "next/navigation";
import { erpSession } from "@/lib/erp";
import ModeSelector from "@/components/ModeSelector";
import { workspaceAccess } from '@/lib/workspace-access.mjs';

export const dynamic = "force-dynamic";

export default async function ChooseModePage() {
  const session = await erpSession();
  if (!session) redirect("/");
  const access = await workspaceAccess(session);
  return <ModeSelector phone={session.user.phone} allowedModes={access.modes} admin={access.admin} />;
}
