import { erpError } from "@/lib/erp";
import { cardField, validId } from "@/lib/erp-mapping";
import { rankJobCardsByName } from "@/lib/production-auto-match";
import { searchErpJobCardsByName } from "@/lib/erp-job-search";
import { errorResponse } from "@/lib/http";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const search = new URL(request.url).searchParams.get("search")?.trim() || "";
    const sourceJobName = new URL(request.url).searchParams.get("jobName")?.trim() || "";
    const sourceJobNameSearch = new URL(request.url).searchParams.get("jobNameSearch")?.trim() || "";
    const clientName = new URL(request.url).searchParams.get("clientName")?.trim() || "";
    const workDate = new URL(request.url).searchParams.get("workDate")?.trim() || "";
    if (search.length < 2 || search.length > 100) throw new Error("Enter a PDF Job No. or Job Name.");
    let rawCards;
    let searchedTerms = [search];
    if (validId(search)) {
      const result = await pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(search)}`);
      if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP job-card search");
      rawCards = result.body;
    } else {
      const result = await searchErpJobCardsByName({ jobName: sourceJobName || search, jobNameSearch: sourceJobNameSearch || search, workDate });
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
    const closest = ranked[0]?.nameScore >= 0.8 ? ranked[0] : null;
    const suggestedJobCardNumber = closest ? Number(cardField(closest.card, ["jobCardNumber", "jobCardNo", "id"])) : null;
    if (suggestedJobCardNumber) {
      cards.sort((left, right) => (right.jobCardNumber === suggestedJobCardNumber) - (left.jobCardNumber === suggestedJobCardNumber));
    }
    return Response.json({
      cards,
      suggestedJobCardNumber,
      jobNameMatchScore: closest ? Math.round(closest.score * 100) : null,
      matchMethod: closest ? "text-similarity" : null,
      matchReason: null,
      autoSelected: Boolean(suggestedJobCardNumber),
      aiSearchUsed: false,
      aiNote: null,
      searchedTerms,
    });
  } catch (error) { return errorResponse(error, 400); }
}
