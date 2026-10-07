import { productionShift } from "./production-policy.mjs";
import { normalizeProductionDate, suggestedProductionDate } from "./production-date.mjs";

const SECTION = /\bsection\s*[:#-]?\s*([A-D])\b/i;
const CIRCLED = "①②③④⑤⑥⑦⑧⑨";

export function printingRowLocation(entry) {
  const evidence = `${entry.sourceRow || ""} | ${entry.rawText || ""}`;
  const section = String(entry.sectionLabel || SECTION.exec(evidence)?.[1] || "").toUpperCase();
  const circledMark = evidence.match(/[①②③④⑤⑥⑦⑧⑨]/)?.[0];
  const circled = circledMark ? CIRCLED.indexOf(circledMark) + 1 : 0;
  const number = Number(entry.circledNumber || (circled > 0 ? circled : /\brow\s*[:#-]?\s*(\d+)/i.exec(entry.sourceRow || "")?.[1]));
  return { section, circledNumber: Number.isInteger(number) && number > 0 ? number : null };
}

export function sideFromPrintingRow(entry) {
  if (/^[1-9][A-Z]$/i.test(String(entry.side || "").trim())) return String(entry.side).trim().toUpperCase();
  const row = String(entry.rawText || "").split(/\|\s*Row:/i).at(-1);
  return /(?:^|\s)([1-9][A-Z])\s*$/i.exec(row)?.[1]?.toUpperCase() || entry.side || null;
}

export function setNumberFromSection(rawText) {
  const section = String(rawText || "").split(/\|\s*Section:/i)[1]?.split(/\|\s*Row:/i)[0] || "";
  return /\bset\s*(?:no\.?\s*)?[-:#(]?\s*(\d{1,5})\b/i.exec(section)?.[1] || null;
}

export function printingJobNumberFromSection(rawText) {
  const section = String(rawText || "").split(/\|\s*Section:/i)[1]?.split(/\|\s*Row:/i)[0] || "";
  const match = /\bjob\s*(?:no\.?|n\.?|#)\s*[-:#(]?\s*(\d{2,7})\b/i.exec(section);
  return match ? Number(match[1]) : null;
}

export function applyPrintingPageHeaders(entries, headers, dateContext = {}) {
  const byPage = new Map((headers || []).map((header) => [Number(header.page), header]));
  return entries.map((entry) => {
    if (!/print/i.test(String(entry.processType || ""))) return entry;
    const header = byPage.get(Number(entry.page));
    const location = printingRowLocation(entry);
    const date = header?.rawDate ? suggestedProductionDate(header.rawDate, { ...dateContext, uploadDate: entry.createdAt || dateContext.uploadDate }) : null;
    const sourceRow = location.section && location.circledNumber ? `Page ${entry.page} Section ${location.section} Row ${location.circledNumber}` : entry.sourceRow;
    const currentDate = normalizeProductionDate(entry.workDate);
    const machine = header ? header.machine?.trim() : entry.sourceMachineName;
    const rawHeaderText = header?.rawText?.trim() || "";
    const setNumber = setNumberFromSection(entry.rawText);
    const sectionJobNumber = printingJobNumberFromSection(entry.rawText);
    const reference = setNumber && !new RegExp(`\\bset\\s*(?:no\\.?\\s*)?[-:#(]?\\s*${setNumber}\\b`, "i").test(entry.reference || "")
      ? [entry.reference, `Set No ${setNumber}`].filter(Boolean).join(" | ") : entry.reference;
    return {
      ...entry,
      sourceRow,
      sectionLabel: location.section || null,
      circledNumber: location.circledNumber,
      sourceMachineName: machine || null,
      shift: productionShift({ ...entry, shift: header?.shift || entry.shift, rawHeaderText }),
      workDate: date?.value || currentDate,
      dateSource: date ? "header-crop" : entry.dateSource,
      dateNeedsConfirmation: Boolean(date ? date.confirm : entry.dateNeedsConfirmation),
      dateSourceText: date?.source || entry.dateSourceText || null,
      rawHeaderText,
      printedPageNumber: header?.printedPageNumber ?? null,
      side: sideFromPrintingRow(entry),
      reference,
      setNumber: setNumber ? Number(setNumber) : null,
      jobNumber: sectionJobNumber || (setNumber && Number(entry.jobNumber) === Number(setNumber) ? null : entry.jobNumber),
      jobNumberSource: sectionJobNumber ? "section-label" : entry.jobNumberSource,
      ...(header && !machine ? { uncertainties: [...new Set([...(entry.uncertainties || []), "HEADER_MACHINE_MISSING: top crop did not yield a machine; inspect ERP machine options."])] } : {}),
    };
  });
}

export function looksLikePrintingProductionRow(entry) {
  if (!/print/i.test(String(entry.processType || ""))) return true;
  const row = String(entry.rawText || "").split(/\|\s*Row:/i).at(-1);
  if (/\b(?:crew|attendance|time\s*(?:in|out)|operator\s*list|maintenance\s*note)\b/i.test(row) && !entry.quantity) return false;
  return Number(entry.quantity) > 0 && Boolean(printingRowLocation(entry).circledNumber);
}
