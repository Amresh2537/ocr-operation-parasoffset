import "server-only";
import { erpRequest, requireErpSession } from "./erp";
import { createMasterCache } from "./master-cache.mjs";

const globalForCache = globalThis;
const cache = globalForCache.__parasPdfErpMasterCache ||= createMasterCache((path) => erpRequest("GET", path), 60_000);

export async function pdfErpMasterRequest(path) {
  await requireErpSession();
  return cache.get(path);
}

export function invalidatePdfErpMasterCache(prefix = "") {
  cache.invalidate(prefix);
}
