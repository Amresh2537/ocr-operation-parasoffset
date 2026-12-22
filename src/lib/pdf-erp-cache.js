import "server-only";
import { erpRequest, requireErpSession } from "./erp";
import { createMasterCache } from "./master-cache.mjs";
import { readPdfMachineCatalog } from './pdf-machine-catalog.mjs';

const globalForCache = globalThis;
// Machine definitions change far less often than production quantities. Reuse
// the slow catalogue across reviews; operation and card context retain 60s TTLs.
const cache = globalForCache.__parasPdfErpMasterCacheV3 ||= createMasterCache(
  (path) => path === '/api/schedule/machines'
    ? readPdfMachineCatalog(masterPath => erpRequest('GET', masterPath))
    : erpRequest("GET", path),
  (path) => path === "/api/schedule/machines" ? 5 * 60_000 : 60_000,
);
// Interactive reviews have a short deadline. Keep their in-flight requests
// separate so they cannot shorten background readiness or save validation.
const interactiveCache = globalForCache.__parasPdfErpInteractiveMasterCacheV2 ||= createMasterCache(
  () => readPdfMachineCatalog(path => erpRequest("GET", path, undefined, { readTimeoutMs: 12_000, readAttempts: 1 })),
  5 * 60_000,
);

export async function pdfErpMasterRequest(path, { interactive = false } = {}) {
  await requireErpSession();
  return (interactive && path === '/api/schedule/machines' ? interactiveCache : cache).get(path);
}

export function invalidatePdfErpMasterCache(prefix = "") {
  cache.invalidate(prefix);
  interactiveCache.invalidate(prefix);
}
