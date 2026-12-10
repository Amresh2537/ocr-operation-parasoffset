export const resolvedDispatchStates = new Set(["POSTED", "ALREADY_RECORDED", "FORCE_CLOSED", "REJECTED", "SOURCE_OPTIONAL"]);

export function needsDispatchReview(row) {
  return row.quantityRole !== 'charge_only' && !resolvedDispatchStates.has(row.processingState);
}

export function dispatchDnStatus(row) {
  if (!row.linkedDnNos) return /delivery/i.test(row.voucherTypeName || "") ? "Delivery note" : "No DN reference";
  if (row.flags?.some(flag => /dn_|invoice_dn/.test(flag.code))) return "Needs link review";
  return ["POSTED", "ALREADY_RECORDED"].includes(row.processingState) ? "Verified in ERP" : "Pending verification";
}

// Only compare numbers within the same company, voucher type and numbering series.
// Report ranges rather than expanding potentially very large gaps into individual numbers.
export function dispatchSequenceGaps(documents) {
  const series = new Map();
  for (const doc of documents) {
    const match = String(doc.voucherNumber || "").match(/^(.*?)(\d+)(\/[^/]+)?$/);
    if (!match) continue;
    const number = Number(match[2]);
    if (!Number.isSafeInteger(number)) continue;
    const key = JSON.stringify([doc.companyKey, doc.voucherTypeName, match[1], match[3] || ""]);
    if (!series.has(key)) series.set(key, { company: doc.company || doc.companyKey, type: doc.voucherTypeName, prefix: match[1], suffix: match[3] || "", numbers: new Map() });
    const group = series.get(key);
    if (!group.numbers.has(number)) group.numbers.set(number, doc);
  }
  return [...series.values()].map(group => {
    const sorted = [...group.numbers.entries()].sort((a, b) => a[0] - b[0]);
    const gaps = [];
    for (let i = 1; i < sorted.length; i++) {
      const [before, beforeDoc] = sorted[i - 1], [after, afterDoc] = sorted[i];
      if (after - before > 1) gaps.push({ from: before + 1, to: after - 1, count: after - before - 1, between: `${beforeDoc.voucherNumber} → ${afterDoc.voucherNumber}`, startDate: beforeDoc.voucherDate, endDate: afterDoc.voucherDate });
    }
    return { company: group.company, type: group.type, prefix: group.prefix, suffix: group.suffix, first: sorted[0]?.[1].voucherNumber, last: sorted.at(-1)?.[1].voucherNumber, gaps, missing: gaps.reduce((sum, gap) => sum + gap.count, 0) };
  });
}
