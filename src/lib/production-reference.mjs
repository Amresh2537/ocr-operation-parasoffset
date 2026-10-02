const compact = (value) => String(value || "").normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function referenceWarning(pdfReference, erpJobName, erpComponent) {
  const text = String(pdfReference || "").toUpperCase().replace(/\bSET\s*(?:NO\.?\s*)?[-:#(]?\s*\d+\b/g, "");
  const tokens = [...new Set([...(text.match(/[A-Z]{2,}\s*-?\s*\d+[A-Z0-9-]*/g) || []), ...(text.match(/[A-Z0-9]{5,}/g) || [])].map(compact))]
    .filter((token) => !/^SETNO?\d+$/.test(token));
  const target = compact(`${erpJobName || ""} ${erpComponent || ""}`);
  if (!tokens.length || tokens.some((token) => target.includes(token))) return null;
  return `PDF reference “${pdfReference}” is not visible in ERP job “${erpJobName || "?"}” / component “${erpComponent || "?"}”. Confirm it as secondary evidence.`;
}

export function partyWarning(pdfParty, erpParty) {
  if (!pdfParty || !erpParty || compact(pdfParty) === compact(erpParty)) return null;
  return `PDF party “${pdfParty}” differs from ERP party “${erpParty}”. The exact Job No. remains the primary match.`;
}
