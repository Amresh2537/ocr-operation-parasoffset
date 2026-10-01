import "server-only";
import { erpError } from "./erp";
import { pdfErpMasterRequest } from "./pdf-erp-cache";
import { cardField, validId } from "./erp-mapping";

const SEARCH_NOISE = new Set(["job", "name", "the", "and", "many", "items", "book", "books", "part", "volume", "vol"]);

export function jobNameSearchTerms(...values) {
  const terms = [];
  for (const value of values) {
    const clean = String(value || "").normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
    if (clean.length < 2) continue;
    const knownSpacingAliases = clean
      .replace(/\bbellavita\b/giu, "Bella Vita")
      .replace(/\bceomon\b/giu, "CEO Man");
    const words = clean.split(" ").filter(Boolean);
    const meaningful = words.filter((word) => word.length > 1 && !SEARCH_NOISE.has(word.toLocaleLowerCase()));
    terms.push(clean, knownSpacingAliases);
    if (meaningful.length >= 2) terms.push(meaningful.slice(0, 3).join(" "), meaningful.slice(0, 2).join(" "));
    terms.push(...meaningful.filter((word) => word.length >= 4).slice(0, 2));
  }
  return [...new Set(terms.filter((term) => term.length >= 2))].slice(0, 5);
}

export function financialYearForDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const startYear = month >= 4 ? year : year - 1;
  return { fyStart: `${startYear}-04-01`, fyEnd: `${startYear + 1}-03-31`, label: `${startYear}-${String(startYear + 1).slice(-2)}` };
}

export async function searchErpJobCardsByName({ jobName, jobNameSearch, workDate, extraTerms = [] }) {
  const terms = [...new Set([...jobNameSearchTerms(jobNameSearch, jobName), ...extraTerms.map((term) => String(term).trim()).filter(Boolean)])].slice(0, 10);
  const financialYear = financialYearForDate(workDate);
  const cardsById = new Map();
  const responses = await Promise.all(terms.map(async (term) => {
    const params = new URLSearchParams({ search: term });
    if (financialYear) {
      params.set("fyStart", financialYear.fyStart);
      params.set("fyEnd", financialYear.fyEnd);
    }
    return pdfErpMasterRequest(`/api/job-cards?${params.toString()}`);
  }));
  for (const result of responses) {
    if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job Name search");
    for (const card of result.body) {
      const id = cardField(card, ["jobCardNumber", "jobCardNo", "id"]);
      if (validId(id)) cardsById.set(String(id), card);
    }
    if (cardsById.size >= 50) break;
  }
  return { cards: [...cardsById.values()].slice(0, 50), terms, financialYear };
}
