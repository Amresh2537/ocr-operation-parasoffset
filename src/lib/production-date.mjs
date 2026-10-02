function dateAnchorTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? NaN : new Date(`${date.toISOString().slice(0, 10)}T00:00:00Z`).getTime();
}

const DATE_PATTERN = /\b(\d{1,2})\s*[/-]\s*(\d{1,2})\s*[/-]\s*'?\d{2,4}\b/g;

export function suggestedProductionDate(value, { referenceDate = new Date(), uploadDate } = {}) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{1,2})\s*[/-]\s*(\d{1,2})\s*[/-]\s*('?\d{2,4})$/);
  if (!match) return null;
  const yearText = match[3].replace(/^'/, "");
  const year = yearText === "026" ? 2026 : yearText.length === 2 ? 2000 + Number(yearText) : Number(yearText);
  const month = Number(match[2]);
  const day = Number(match[1]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2020 || year > new Date().getUTCFullYear() + 1 || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  const anchors = [referenceDate, uploadDate].filter(Boolean).map(dateAnchorTime).filter(Number.isFinite);
  const recent = anchors.some(anchor => Math.abs(date.getTime() - anchor) <= 45 * 86400000);
  const ambiguous = day <= 12 && month <= 12 && day !== month;
  return { value: date.toISOString().slice(0, 10), confirm: !recent || ambiguous, source: text };
}

export function normalizeProductionDate(value) {
  const text = String(value || "").trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!iso) return suggestedProductionDate(text)?.value || null;
  const year = Number(iso[1]);
  const month = Number(iso[2]);
  const day = Number(iso[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function dateFromEvidence(rawText) {
  const text = String(rawText || "");
  const header = text.split(/\|\s*Section:/i)[0];
  const row = text.split(/\|\s*Row:/i)[1] || "";
  const candidates = [];
  for (const part of [row, header]) {
    for (const match of part.matchAll(DATE_PATTERN)) {
      const date = normalizeProductionDate(match[0]);
      if (date) candidates.push(date);
    }
    if (candidates.length) break;
  }
  return [...new Set(candidates)].length === 1 ? candidates[0] : null;
}

export function propagateProductionDates(entries, context = {}) {
  const prepared = entries.map((entry) => {
    const evidence = dateFromEvidence(entry.rawText);
    const suggested = suggestedProductionDate(entry.workDate, { ...context, uploadDate: entry.uploadDate || entry.createdAt || context.uploadDate }) || suggestedProductionDate((entry.rawText || "").match(DATE_PATTERN)?.[0], { ...context, uploadDate: entry.uploadDate || entry.createdAt || context.uploadDate });
    const date = normalizeProductionDate(entry.workDate) || evidence;
    return { ...entry, workDate: date, dateSource: date ? (normalizeProductionDate(entry.workDate) ? "extracted" : "source-evidence") : "missing", dateNeedsConfirmation: suggested ? suggested.confirm : Boolean(date && productionDateNeedsConfirmation({ ...entry, workDate: date }, context)), dateSourceText: suggested?.source || null };
  });
  const pageDates = new Map();
  for (const entry of prepared) {
    if (!pageDates.has(entry.page)) pageDates.set(entry.page, new Set());
    if (entry.workDate) pageDates.get(entry.page).add(entry.workDate);
  }
  return prepared.map((entry) => {
    if (entry.workDate || /\bdate\b[^|]{0,35}(?:unclear|illegible|\?)/i.test(entry.rawText || "")) return entry;
    const known = [...(pageDates.get(entry.page) || [])];
    return known.length === 1 ? { ...entry, workDate: known[0], dateSource: "same-page" } : entry;
  });
}

export function productionDateNeedsConfirmation(entry, context = {}) {
  const source = entry.dateSourceText && normalizeProductionDate(entry.dateSourceText) === normalizeProductionDate(entry.workDate) ? entry.dateSourceText : entry.workDate;
  const suggested = suggestedProductionDate(source, { ...context, uploadDate: entry.uploadDate || entry.createdAt || context.uploadDate });
  if (suggested) return suggested.confirm;
  const iso = normalizeProductionDate(source);
  if (!iso) return true;
  const date = new Date(iso).getTime();
  const anchors = [context.referenceDate || new Date(), entry.uploadDate || entry.createdAt || context.uploadDate].filter(Boolean);
  return !anchors.some(anchor => Math.abs(date - dateAnchorTime(anchor)) <= 45 * 86400000);
}
