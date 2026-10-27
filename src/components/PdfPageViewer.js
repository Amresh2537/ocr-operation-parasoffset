"use client";

import { useEffect, useRef, useState } from "react";
export default function PdfPageViewer({ url, pageNumber, title, onPageCount }) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [state, setState] = useState({ loading: true, error: "" });
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [zoom, setZoom] = useState(1);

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
    const controller = new AbortController();
    queueMicrotask(() => { if (active) setState({ loading: true, error: "" }); });
    (async () => {
      const pdfjs = await import("pdfjs-dist");
      if (!active) return;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `PDF download failed (HTTP ${response.status}).`);
      }
      const data = new Uint8Array(await response.arrayBuffer());
      if (!active) return;
      loadingTask = pdfjs.getDocument({ data });
      const document = await loadingTask.promise;
      if (!active) return;
      onPageCount?.(document.numPages);
      const page = await document.getPage(Math.min(Math.max(Number(pageNumber) || 1, 1), document.numPages));
      const initial = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.max((width - 4) / initial.width, 0.1) * zoom });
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
      if (active) setState({ loading: false, error: "" });
    })().catch((error) => {
      if (active && error?.name !== "RenderingCancelledException") {
        setState({ loading: false, error: `The PDF preview could not be loaded. ${error?.message || "Use the Open PDF button."}` });
      }
    });
    return () => {
      active = false;
      controller.abort();
      renderTask?.cancel();
      void loadingTask?.destroy().catch(() => {});
    };
  }, [pageNumber, url, width, previewRevision, zoom, onPageCount]);

  return (
    <div className="pdf-preview">
      <div className="pdf-preview-toolbar" role="group" aria-label="PDF zoom">
        <span>PDF view</span>
        <button type="button" aria-label="Zoom out PDF" disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - .25))}>−</button>
        <output aria-label="PDF zoom level">{Math.round(zoom * 100)}%</output>
        <button type="button" aria-label="Zoom in PDF" disabled={zoom >= 2.5} onClick={() => setZoom(value => Math.min(2.5, value + .25))}>+</button>
        <button type="button" onClick={() => setZoom(1)}>Fit page width</button>
      </div>
      <div className="pdf-page-viewer" ref={containerRef} aria-label={title}>
        {state.loading ? <div className="pdf-viewer-message">PDF page loading…</div> : null}
        {state.error ? <div className="pdf-viewer-message error">{state.error}<button type="button" className="btn secondary" onClick={() => setPreviewRevision(value => value + 1)}>Retry PDF preview</button><a className="btn secondary" target="_blank" rel="noreferrer" href={`${url}#page=${pageNumber}`}>Open PDF</a></div> : null}
        <div className="pdf-page-surface" style={{ width: canvasWidth || "100%" }}>
          <canvas ref={canvasRef} hidden={Boolean(state.error)} />
        </div>
      </div>
    </div>
  );
}
