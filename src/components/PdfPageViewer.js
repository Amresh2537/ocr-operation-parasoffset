"use client";

import { useEffect, useRef, useState } from "react";
import { locatePdfRow } from "@/lib/pdf-row-location.mjs";

export default function PdfPageViewer({ url, pageNumber, title, rowEvidence }) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [state, setState] = useState({ loading: true, error: "" });
  const [highlight, setHighlight] = useState(null);
  const [canvasWidth, setCanvasWidth] = useState(0);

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
    queueMicrotask(() => { if (active) setState({ loading: true, error: "" }); });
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
        } catch { /* Scanned/image PDFs can still use an approximate row region. */ }
        const location = rowEvidence ? locatePdfRow(items, rowEvidence, viewport.height) : null;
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
  }, [pageNumber, rowEvidence, url, width]);

  return (
    <div className="pdf-page-viewer" ref={containerRef} aria-label={title}>
      {state.loading ? <div className="pdf-viewer-message">PDF page loading…</div> : null}
      {state.error ? <div className="pdf-viewer-message error">{state.error}<a className="btn secondary" target="_blank" rel="noreferrer" href={`${url}#page=${pageNumber}`}>Open PDF</a></div> : null}
      <div className="pdf-page-surface" style={{ width: canvasWidth || "100%" }}>
        <canvas ref={canvasRef} hidden={Boolean(state.error)} />
        {highlight && !state.error ? <div className={`pdf-row-highlight ${["approximate", "extracted position"].includes(highlight.method) ? "approximate" : ""}`} style={{ top: highlight.y, height: highlight.height }}><span>{highlight.method === "approximate" ? "Likely row area · verify on PDF" : highlight.method === "extracted position" ? "Extracted row area · verify on PDF" : "Selected row · verify on PDF"}</span></div> : null}
      </div>
    </div>
  );
}
