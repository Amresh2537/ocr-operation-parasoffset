// Presentation only: do not change the stored row identity or ERP mapping.
export function pdfRowNumber(source = {}) {
  if (source.circledNumber) return String(source.circledNumber).normalize('NFKC');
  const label = String(source.sourceRow || '').normalize('NFKC');
  const match = /\brow\s*(?:no\.?\s*)?[:#-]?\s*\(?([0-9]+|[ivxlcdm]+)\)?(?=\s|[.,;:()/-]|$)/i.exec(label);
  return match ? match[1].toUpperCase() : null;
}
