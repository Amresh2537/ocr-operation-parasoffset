const normalized = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

export function correctedPdfRow(bounds, pageHeight) {
  if (!bounds || typeof bounds.top !== 'number' || typeof bounds.bottom !== 'number'
    || !(bounds.top >= 0 && bounds.bottom <= 1 && bounds.bottom > bounds.top)) return null;
  return { y: bounds.top * pageHeight, height: (bounds.bottom - bounds.top) * pageHeight, method: 'manually corrected' };
}

export function locatePdfRow(items, entry, pageHeight) {
  const top = Number(entry?.rowTopFraction);
  const bottom = Number(entry?.rowBottomFraction);
  const extracted = entry?.rowTopFraction != null && entry?.rowBottomFraction != null
    && top >= 0 && bottom <= 1 && bottom > top
    ? { y: Math.round(pageHeight * top), height: Math.max(28, Math.round(pageHeight * (bottom - top))), method: "extracted position" } : null;
  const lines = [];
  for (const item of items || []) {
    if (!item.text?.trim() || !Number.isFinite(item.y)) continue;
    const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 8);
    if (line) line.text += ` ${item.text}`;
    else lines.push({ y: item.y, text: item.text });
  }
  lines.sort((a, b) => a.y - b.y);
  const job = String(entry?.jobNumber || "");
  const qty = String(entry?.quantity || "");
  const name = normalized(entry?.jobName || entry?.clientName).split(" ").filter((part) => part.length >= 3);
  const shift = normalized(entry?.shift || entry?.sourceRow).includes("night") ? "night" : normalized(entry?.shift || entry?.sourceRow).includes("day") ? "day" : "";
  let best = null;
  const exactMatches = [];
  for (let index = 0; index < lines.length; index += 1) {
    const nearby = lines.slice(Math.max(0, index - 2), index + 3).map((line) => normalized(line.text)).join(" ");
    const line = normalized(lines[index].text);
    // Require both identifiers on this line, rather than borrowing a job from
    // a neighbouring production row. Text evidence outranks AI coordinates.
    if (job && qty && job !== qty && new RegExp(`\\b${qty}\\b`).test(line)) {
      const jobLine = [lines[index], lines[index - 1], lines[index + 1]].find(candidate => candidate
        && Math.abs(candidate.y - lines[index].y) <= Math.min(40, pageHeight * .04)
        && new RegExp(`\\b${job}\\b`).test(normalized(candidate.text)));
      // Do not combine the quantity of an explicitly different job with this job.
      const otherJob = /\bjob\s*(?:card|no|number)?\s*(\d+)/.exec(line)?.[1];
      if (jobLine && (!otherJob || otherJob === job)) exactMatches.push({
        y: Math.max(0, Math.min(jobLine.y, lines[index].y) - 18),
        height: Math.abs(jobLine.y - lines[index].y) + 38, method: "text match",
      });
    }
    const hasJob = Boolean(job && new RegExp(`\\b${job}\\b`).test(nearby));
    const hasQty = Boolean(qty && new RegExp(`\\b${qty}\\b`).test(line));
    const nameHits = name.filter((part) => nearby.includes(part)).length;
    const score = Number(hasJob) * 5 + Number(hasQty) * 4 + Math.min(nameHits, 2) * 2
      + Number(Boolean(shift && nearby.includes(shift)));
    if (score > (best?.score || 0)) best = { y: lines[index].y, score, exact: Boolean(hasJob && hasQty) };
  }
  if (exactMatches.length === 1) return exactMatches[0];
  if (extracted) return extracted;
  if (best?.score >= 5) return { y: Math.max(0, best.y - 18), height: 38, method: "text hint" };
  // Row number and shift do not determine coordinates on handwritten pages.
  return null;
}
