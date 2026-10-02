import { discoverJobCards, publicJobCard, cardConflictMessage } from "@/lib/job-card-match.mjs";
import { validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";
import { getWorkspaceSkills } from "@/lib/workspace-skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const search = params.get("search")?.trim() || "";
    if (!search || search.length > 1000) throw new Error("Enter a PDF Job No. or Job Name.");
    const skills = await getWorkspaceSkills();
    const source = Object.fromEntries(["jobName", "jobNameSearch", "clientName", "reference", "processType", "workDate"].map(key => [key, params.get(key) || ""]));
    if (validId(search)) source.jobNumber = Number(search);
    else source.jobName ||= search;
    const result = await discoverJobCards({ ...source, ...skills }, pdfErpMasterRequest);
    const conflicts = result.cards.filter(card => card.idMatch && card.nameConflict);
    return Response.json({
      cards: result.cards.map(publicJobCard),
      suggestedJobCardNumber: result.suggested?.jobCardNumber || null,
      suggestedJobCardKey: result.suggested?.cardKey || null,
      jobNameMatchScore: result.suggested ? Math.round(result.suggested.score * 100) : null,
      matchMethod: "token-text-matching",
      matchReason: conflicts.map(card => cardConflictMessage(source, card)).join(" "),
      autoSelected: result.autoSelected, needsReview: result.needsReview,
      searchedTerms: result.terms,
    });
  } catch (error) { return errorResponse(error, 400); }
}
