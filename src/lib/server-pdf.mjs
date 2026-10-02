export async function loadServerPdfJs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Register on every load: hot reload can retain the module cache while
  // replacing globals. The server uses the same installed PDF.js version.
  const { WorkerMessageHandler } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  globalThis.pdfjsWorker = { WorkerMessageHandler };
  return pdfjs;
}
