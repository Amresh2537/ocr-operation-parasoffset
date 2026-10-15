"use client";

import { useEffect, useRef, useState } from "react";
import { locatePdfRow, correctedPdfRow } from "@/lib/pdf-row-location.mjs";
import { rowIdentity } from "@/lib/row-identity.mjs";

export default function PdfPageViewer({ url, pageNumber, title, rowEvidence }) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [state, setState] = useState({ loading: true, error: "" });
  const [highlight, setHighlight] = useState(null);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [pageHeight, setPageHeight] = useState(0);
  const [adjustment, setAdjustment] = useState(null);
  const [correctionMessage, setCorrectionMessage] = useState("");
  const correctionKey = `pdf-row-highlight:v1:${url}:${pageNumber}:${rowEvidence ? rowIdentity({ ...rowEvidence, fileId: url }) : "page"}`;

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const updateWidth = () => setWidth(Math.floor(element.clientWidth));
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!width) return undefined;
    let active = true;
    let loadingTask;
    let renderTask;
    let document;
    queueMicrotask(() => { if (active) { setState({ loading: true, error: "" }); setHighlight(null); setAdjustment(null); setCorrectionMessage(""); } });
    (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      loadingTask = pdfjs.getDocument({ url });
      document = await loadingTask.promise;
      const page = await document.getPage(Math.min(Math.max(Number(pageNumber) || 1, 1), document.numPages));
      const initial = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.max((width - 4) / initial.width, 0.5) });
      const canvas = canvasRef.current;
      if (!active || !canvas) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      setCanvasWidth(Math.floor(viewport.width));
      setPageHeight(viewport.height);
      renderTask = page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
        transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0],
      });
      await renderTask.promise;
      if (active) {
        let items = [];
        try {
          const text = await page.getTextContent();
          items = text.items.map((item) => ({ text: item.str, y: viewport.convertToViewportPoint(item.transform[4], item.transform[5])[1] }));
        } catch { /* Scanned PDFs may have no searchable text layer. */ }
        if (!active) return;
        let correction = null;
        try { correction = correctedPdfRow(JSON.parse(localStorage.getItem(correctionKey)), viewport.height); } catch { /* Storage may be unavailable. */ }
        const location = rowEvidence ? correction || locatePdfRow(items, rowEvidence, viewport.height) : null;
        setHighlight(location);
        setState({ loading: false, error: "" });
        if (location && containerRef.current) containerRef.current.scrollTop = Math.max(0, location.y - containerRef.current.clientHeight / 3);
      }
    })().catch((error) => {
      if (active && error?.name !== "RenderingCancelledException") {
        setState({ loading: false, error: "The PDF preview could not be loaded. Use the Open PDF button." });
      }
    });
    return () => {
      active = false;
      renderTask?.cancel();
      loadingTask?.destroy();
      document?.destroy();
    };
  }, [pageNumber, rowEvidence, url, width, correctionKey]);

  const displayedHighlight = adjustment ? correctedPdfRow(adjustment, pageHeight) : highlight;

  function saveCorrection() {
    const location = correctedPdfRow(adjustment, pageHeight);
    if (!location) return;
    setHighlight(location);
    setAdjustment(null);
    try {
      localStorage.setItem(correctionKey, JSON.stringify(adjustment));
      setCorrectionMessage("Highlight saved for this row in this browser.");
    } catch { setCorrectionMessage("Highlight corrected for this view. Browser storage is unavailable."); }
  }

  return (
    <div className="pdf-page-viewer" ref={containerRef} aria-label={title}>
      {state.loading ? <div className="pdf-viewer-message">PDF page loading…</div> : null}
      {state.error ? <div className="pdf-viewer-message error">{state.error}<a className="btn secondary" target="_blank" rel="noreferrer" href={`${url}#page=${pageNumber}`}>Open PDF</a></div> : null}
      {rowEvidence && !state.loading && !state.error ? <div className="pdf-highlight-controls">
        <p>{highlight?.method === "manually corrected" ? "Row highlight corrected in this browser." : highlight?.method === "text match" ? "Row located using PDF text." : highlight ? "Estimated position · check the row against its job number and quantity." : "Exact row position unavailable. Adjust the highlight to mark the correct row."}</p>
        {adjustment ? <>
          <label>Row top <input type="range" min="0" max="99.9" step="0.1" value={adjustment.top * 100} onChange={event => setAdjustment(value => ({ ...value, top: Math.min(Number(event.target.value) / 100, value.bottom - .001) }))} /></label>
          <label>Row bottom <input type="range" min="0.1" max="100" step="0.1" value={adjustment.bottom * 100} onChange={event => setAdjustment(value => ({ ...value, bottom: Math.max(Number(event.target.value) / 100, value.top + .001) }))} /></label>
          <button type="button" className="btn secondary" onClick={saveCorrection}>Save highlight</button>
          <button type="button" className="text-action" onClick={() => setAdjustment(null)}>Cancel</button>
        </> : <button type="button" className="btn secondary" onClick={() => setAdjustment({ top: highlight ? highlight.y / pageHeight : .2, bottom: highlight ? Math.min(1, (highlight.y + highlight.height) / pageHeight) : .3 })}>Adjust highlight</button>}
        {correctionMessage ? <p role="status">{correctionMessage}</p> : null}
      </div> : null}
      <div className="pdf-page-surface" style={{ width: canvasWidth || "100%" }}>
        <canvas ref={canvasRef} hidden={Boolean(state.error)} />
        {displayedHighlight && !state.loading && !state.error ? <div className={`pdf-row-highlight ${["text hint", "extracted position"].includes(displayedHighlight.method) ? "approximate" : ""}`} style={{ top: displayedHighlight.y, height: displayedHighlight.height }}><span>{adjustment ? "Adjusting row area" : displayedHighlight.method === "manually corrected" ? "Corrected row area" : displayedHighlight.method === "text match" ? "Selected row · verify on PDF" : "Estimated row area · verify on PDF"}</span></div> : null}
      </div>
    </div>
  );
}
