import { discoverJobCards, publicJobCard, cardConflictMessage } from "@/lib/job-card-match.mjs";
import { validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { searchErpJobCards } from '@/lib/erp-card-search.mjs';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const search = params.get("search")?.trim() || "";
    if (!search || search.length > 1000) throw new Error("Enter a PDF Job No. or Job Name.");
    const source = Object.fromEntries(["jobName", "jobNameSearch", "clientName", "reference", "processType", "workDate"].map(key => [key, params.get(key) || ""]));
    if (params.get('manual') === '1') {
      if (validId(params.get('jobNumber'))) source.jobNumber = Number(params.get('jobNumber'));
      const result = await searchErpJobCards(search, source, pdfErpMasterRequest);
      return Response.json({ cards: result.cards.map(publicJobCard), total: result.total, autoSelected: false, matchMethod: 'manual-erp-search' });
    }
    const skills = await getWorkspaceSkills();
    const previousJobCardNumber = params.get('previousJobCardNumber');
    if (validId(previousJobCardNumber)) {
      source.previousJobCardNumber = Number(previousJobCardNumber);
      source.previousJobCardKey = (params.get('previousJobCardKey') || '').slice(0, 1000);
    }
    if (validId(search)) source.jobNumber = Number(search);
    else source.jobName ||= search;
    const result = await discoverJobCards({ ...source, ...skills }, pdfErpMasterRequest);
    // Paid suggestions are group-scoped and cached; individual search stays read-only text matching.
    const suggested = result.suggested;
    const cards = result.cards;
    const conflicts = cards.filter(card => card.idMatch && card.nameConflict);
    return Response.json({
      cards: cards.map(publicJobCard),
      suggestedJobCardNumber: suggested?.jobCardNumber || null,
      suggestedJobCardKey: suggested?.cardKey || null,
      jobNameMatchScore: suggested ? Math.round(suggested.score * 100) : null,
      matchMethod: "token-text-matching",
      aiNote: '',
      matchReason: [source.jobNumber && !suggested ? `PDF Job No. ${source.jobNumber} was not found in ERP candidates. Verify the source number; name matches below require manual review.` : '', ...conflicts.map(card => cardConflictMessage(source, card))].filter(Boolean).join(" "),
      autoSelected: result.autoSelected, needsReview: result.needsReview,
      searchedTerms: result.terms,
    });
  } catch (error) { return errorResponse(error, 400); }
}
