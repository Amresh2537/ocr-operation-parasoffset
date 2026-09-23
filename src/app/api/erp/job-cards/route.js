import { erpError, erpRequest } from "@/lib/erp";
import { cardField, validId } from "@/lib/erp-mapping";
import { rankJobCardsByName } from "@/lib/production-auto-match";
import { searchErpJobCardsByName } from "@/lib/erp-job-search";
import { aiJobNameSearchTerms, aiMatchJobCard } from "@/lib/ai-job-matcher";
import { errorResponse } from "@/lib/http";
import { getWorkspaceSkills } from "@/lib/workspace-skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const skills = await getWorkspaceSkills();
    const search = new URL(request.url).searchParams.get("search")?.trim() || "";
    const sourceJobName = new URL(request.url).searchParams.get("jobName")?.trim() || "";
    const sourceJobNameSearch = new URL(request.url).searchParams.get("jobNameSearch")?.trim() || "";
    const clientName = new URL(request.url).searchParams.get("clientName")?.trim() || "";
    const reference = new URL(request.url).searchParams.get("reference")?.trim() || "";
    const processType = new URL(request.url).searchParams.get("processType")?.trim() || "";
    const workDate = new URL(request.url).searchParams.get("workDate")?.trim() || "";
    if (search.length < 2 || search.length > 100) throw new Error("Enter a PDF Job No. or Job Name.");
    let rawCards;
    let searchedTerms = [search];
    let aiSearchUsed = false;
    let aiMatch = null;
    let aiNote = null;
    if (validId(search)) {
      const result = await erpRequest("GET", `/api/job-cards?search=${encodeURIComponent(search)}`);
      if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP job-card search");
      rawCards = result.body;
    } else {
      let result = await searchErpJobCardsByName({ jobName: sourceJobName || search, jobNameSearch: sourceJobNameSearch || search, workDate });
      if (!result.cards.length && process.env.OPENAI_API_KEY) {
        try {
          const extraTerms = await aiJobNameSearchTerms({ jobName: sourceJobName || search, jobNameSearch: sourceJobNameSearch || search, matchingInstructions: skills.matchingInstructions });
          result = await searchErpJobCardsByName({ jobName: sourceJobName || search, jobNameSearch: sourceJobNameSearch || search, workDate, extraTerms });
          aiSearchUsed = true;
        } catch (error) {
          aiNote = `AI spelling search unavailable: ${String(error.message || error).slice(0, 160)}`;
        }
      }
      rawCards = result.cards;
      searchedTerms = result.terms;
      if (result.financialYear) searchedTerms = searchedTerms.map((term) => `${term} [FY ${result.financialYear.label}]`);
    }
    let cards = rawCards.filter((item) => item && validId(cardField(item, ["jobCardNumber", "jobCardNo", "id"]))).slice(0, 50).map((item) => ({
      jobCardNumber: Number(cardField(item, ["jobCardNumber", "jobCardNo", "id"])),
      jobNumber: String(cardField(item, ["jobNumber", "jobNo", "productionJobNumber"])),
      clientName: String(cardField(item, ["clientName", "client", "customerName"])),
      jobName: String(cardField(item, ["jobName", "name", "title"])),
      poNumber: String(cardField(item, ["poNumber", "po", "purchaseOrder"])),
      status: String(cardField(item, ["status"])),
    }));
    const ranked = !validId(search) ? rankJobCardsByName(cards, {
      jobName: sourceJobName || search,
      jobNameSearch: sourceJobNameSearch || search,
      clientName,
    }) : [];
    if (ranked.length) cards = ranked.map((item) => item.card);
    if (!validId(search) && cards.length && process.env.OPENAI_API_KEY) {
      try {
        aiMatch = await aiMatchJobCard({
          source: { jobName: sourceJobName || search, jobNameSearch: sourceJobNameSearch || search, clientName, reference, processType },
          cards,
          matchingInstructions: skills.matchingInstructions,
        });
      } catch (error) {
        aiNote = `AI candidate comparison unavailable: ${String(error.message || error).slice(0, 160)}`;
      }
    }
    const closest = ranked[0]?.nameScore >= 0.8 ? ranked[0] : null;
    const acceptedAiMatch = aiMatch?.confidence >= 80 ? aiMatch : null;
    const suggestedJobCardNumber = acceptedAiMatch?.jobCardNumber
      || (closest ? Number(cardField(closest.card, ["jobCardNumber", "jobCardNo", "id"])) : null);
    if (suggestedJobCardNumber) {
      cards.sort((left, right) => (right.jobCardNumber === suggestedJobCardNumber) - (left.jobCardNumber === suggestedJobCardNumber));
    }
    return Response.json({
      cards,
      suggestedJobCardNumber,
      jobNameMatchScore: aiMatch?.confidence ?? (closest ? Math.round(closest.score * 100) : null),
      matchMethod: aiMatch ? acceptedAiMatch ? "ai" : "ai-review" : closest ? "text-similarity" : null,
      matchReason: aiMatch?.reason || null,
      autoSelected: Boolean(suggestedJobCardNumber),
      aiSearchUsed,
      aiNote,
      searchedTerms,
    });
  } catch (error) { return errorResponse(error, 400); }
}
