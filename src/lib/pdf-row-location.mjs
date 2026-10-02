const normalized = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

export function locatePdfRow(items, entry, pageHeight) {
  const top = Number(entry?.rowTopFraction);
  const bottom = Number(entry?.rowBottomFraction);
  if (entry?.rowTopFraction != null && entry?.rowBottomFraction != null
    && top >= 0 && bottom <= 1 && bottom > top) {
    return { y: Math.round(pageHeight * top), height: Math.max(28, Math.round(pageHeight * (bottom - top))), method: "extracted position" };
  }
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
  for (let index = 0; index < lines.length; index += 1) {
    const nearby = lines.slice(Math.max(0, index - 2), index + 3).map((line) => normalized(line.text)).join(" ");
    const line = normalized(lines[index].text);
    const hasJob = Boolean(job && new RegExp(`\\b${job}\\b`).test(nearby));
    const hasQty = Boolean(qty && new RegExp(`\\b${qty}\\b`).test(line));
    const nameHits = name.filter((part) => nearby.includes(part)).length;
    const score = Number(hasJob) * 5 + Number(hasQty) * 4 + Math.min(nameHits, 2) * 2
      + Number(Boolean(shift && nearby.includes(shift)));
    if (score > (best?.score || 0)) best = { y: lines[index].y, score, exact: Boolean(hasJob && hasQty) };
  }
  if (best?.score >= 5) return { y: Math.max(0, best.y - 18), height: 38, method: best.exact ? "text match" : "text hint" };
  const rowNumber = Number(/\brow\s*(\d+)/i.exec(entry?.sourceRow || "")?.[1]) || 1;
  const fraction = shift === "night" ? 0.60 + (rowNumber - 1) * 0.07 : 0.13 + (rowNumber - 1) * 0.08;
  return { y: Math.round(pageHeight * Math.min(0.88, fraction)), height: Math.max(36, Math.round(pageHeight * 0.07)), method: "approximate" };
}
