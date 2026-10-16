import { correctedSourceJobNumber } from '@/lib/source-job-number.mjs';
import { pdfRowNumber } from '@/lib/pdf-row-reference.mjs';

export default function PdfRowReference({ entry, compact = false }) {
  const source = { ...entry, ...entry.originalSource };
  const corrected = correctedSourceJobNumber(entry);
  if (corrected) source.jobNumber = corrected;
  const sourceRow = String(source.sourceRow || "").normalize("NFKC");
  const rowNumber = pdfRowNumber(source) || pdfRowNumber(entry);
  const section = source.sectionLabel || /\bsection\s*[:#-]?\s*(.+?)(?=\s+row\b|$)/i.exec(sourceRow)?.[1];

  return (
    <div className={`pdf-row-reference${compact ? " compact" : ""}`} aria-label="PDF row reference">
      <strong className="pdf-row-number">{rowNumber ? `Row ${rowNumber}` : "PDF row"}</strong>
      <div className="pdf-row-details">
        <span className="pdf-row-context">Page {source.page}{section ? ` · Section ${section}` : ""}{source.shift ? ` · ${source.shift}` : ""}</span>
        {corrected && Number(entry.originalSource?.jobNumber) !== corrected ? <span className="pdf-row-context">Corrected PDF Job No. {corrected} · original OCR: {entry.originalSource?.jobNumber ?? 'unclear'}</span> : null}
        {!compact ? <>
          <span className="pdf-row-identifiers">Job No. <b>{source.jobNumber ?? "—"}</b><span>Qty <b>{source.quantity ?? "—"}</b></span></span>
          {source.clientName || source.jobName ? <span className="pdf-row-name">{[source.clientName, source.jobName].filter(Boolean).join(" · ")}</span> : null}
        </> : null}
      </div>
    </div>
  );
}
