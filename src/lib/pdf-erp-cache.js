import "server-only";
import { erpRequest, requireErpSession } from "./erp";
import { createMasterCache } from "./master-cache.mjs";

const globalForCache = globalThis;
// Machine definitions change far less often than production quantities. Reuse
// the slow catalogue across reviews; operation and card context retain 60s TTLs.
const cache = globalForCache.__parasPdfErpMasterCache ||= createMasterCache(
  (path) => erpRequest("GET", path),
  (path) => path === "/api/schedule/machines" ? 5 * 60_000 : 60_000,
);

export async function pdfErpMasterRequest(path) {
  await requireErpSession();
  return cache.get(path);
}

export function invalidatePdfErpMasterCache(prefix = "") {
  cache.invalidate(prefix);
}
