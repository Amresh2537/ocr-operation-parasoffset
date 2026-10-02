const clean = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

export function rowLocation(entry) {
  const label = String(entry.sourceRow || "");
  const raw = String(entry.rawText || "");
  const shift = /\b(night|day)\b/i.exec(label)?.[1] || /\b(night|day)\b/i.exec(raw.split(/\|\s*(?:Section|Row):/i)[0])?.[1] || entry.shift || "";
  const section = entry.sectionLabel || /\bsection\s*[:#-]?\s*(.+?)(?=\s+row\b|$)/i.exec(label)?.[1]
    || /\|\s*Section:\s*(.*?)(?=\s*\|\s*Row:|$)/i.exec(raw)?.[1] || "";
  const rowNumber = entry.circledNumber || /\b(?:row|job)\s*(?:no\.?\s*)?[-#:]?\s*(\d+)\b/i.exec(label)?.[1]
    || (Number.isInteger(entry.rowIndex) ? String(entry.rowIndex + 1) : clean(label));
  return { page: Number(entry.page) || 0, shift: clean(shift), section: clean(section), rowNumber: String(rowNumber) };
}

export function rowLocationKey(entry) {
  const { page, shift, section, rowNumber } = rowLocation(entry);
  return [page, shift, section, rowNumber].join("|");
}

export function rowIdentity(entry) {
  const file = String(entry.fileId || entry.driveFileId || entry.fileName || "").trim();
  if (!file) throw new Error("File ID is required for row identity.");
  if (entry.sectionLabel && Number.isInteger(Number(entry.circledNumber)) && Number(entry.circledNumber) > 0) {
    return `${file}|${Number(entry.page) || 0}|${clean(entry.sectionLabel)}|${Number(entry.circledNumber)}`;
  }
  return `${file}|${rowLocationKey(entry)}`;
}
