import { redirect } from "next/navigation";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { erpSession, isErpAdminSession } from "@/lib/erp";
import { APP_MODES, canAccessDispatch, selectedMode } from "@/lib/mode";
import DispatchDashboard from "@/components/DispatchDashboard";

export const dynamic = "force-dynamic";

export default async function DispatchPage() {
  const session = await erpSession();
  if (!session) redirect("/");
  if ((await selectedMode()) !== APP_MODES.DISPATCH) redirect("/choose-mode");
  if (!(await canAccessDispatch())) redirect("/choose-mode");
  let temporaryComparison = null;
  try {
    const reportPath = path.join(process.cwd(), "reports", "temporary-tally-comparison.json");
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    temporaryComparison = {
      checkedAt: report.checkedAt,
      sourceFile: report.sourceFile,
      tally: report.tally,
      erp: report.erp,
      comparison: report.comparison,
      specExampleLiveChecks: report.specExampleLiveChecks,
      dispatchEntryTestReady: report.dispatchEntryTestReady,
    };
  } catch (error) {
    if (error?.code !== "ENOENT") console.error("Could not load the temporary Tally comparison report", error);
  }
  return <DispatchDashboard user={session.user} admin={await isErpAdminSession(session)} temporaryComparison={temporaryComparison} />;
}
