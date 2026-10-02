import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { loadServerPdfJs } from "../src/lib/server-pdf.mjs";

test("server PDF loader restores the worker handler when hot reload clears globals", async () => {
  await loadServerPdfJs();
  delete globalThis.pdfjsWorker;
  await loadServerPdfJs();
  assert.equal(typeof globalThis.pdfjsWorker?.WorkerMessageHandler, "function");
});

test("server PDF rendering uses the preloaded worker even when the chunk-relative worker is missing", async () => {
  const pdfjs = await loadServerPdfJs();
  const previousWorkerSrc = pdfjs.GlobalWorkerOptions.workerSrc;
  pdfjs.GlobalWorkerOptions.workerSrc = "file:///missing-next-chunks/pdf.worker.mjs";
  let document;
  try {
    const buffer = await readFile(new URL("../fixtures/pdf-extraction/printing-komori.pdf", import.meta.url));
    document = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
    const page = await document.getPage(1);
    const viewport = page.getViewport({ scale: 1.6 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    const crop = createCanvas(canvas.width, Math.ceil(canvas.height * 0.14));
    crop.getContext("2d").drawImage(canvas, 0, 0);
    const png = await crop.encode("png");
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok((await page.getTextContent()).items.length > 0);
  } finally {
    await document?.destroy();
    pdfjs.GlobalWorkerOptions.workerSrc = previousWorkerSrc;
  }
});
