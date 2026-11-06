import "server-only";

import { randomUUID } from "node:crypto";
import { transactionMatchesPayload } from "./dispatch-rules.mjs";
import { uniqueJobCards } from "./job-card-match.mjs";
import { dispatchSourceReferences } from "../../bridge/dispatch-references.mjs";

const REQUEST_TIMEOUT_MS = 25_000;

export class DispatchApiError extends Error {
  constructor(message, { status = 502, body = null, code = "DISPATCH_API_ERROR", unknownOutcome = false } = {}) {
    super(message);
    this.name = "DispatchApiError";
    this.status = status;
    this.body = body;
    this.code = code;
    this.unknownOutcome = unknownOutcome;
  }
}

function baseUrl() {
  return String(process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL || "https://parasfms.replit.app").replace(/\/$/, "");
}

function dispatchKey() {
  const key = String(process.env.ERP_DISPATCH_API_KEY || "").trim();
  return key;
}

function serviceKey() {
  const key = String(process.env.ERP_AUTH_SERVICE_KEY || "").trim();
  if (!key) throw new DispatchApiError("ERP_AUTH_SERVICE_KEY is not configured for ERP job lookup/batch writes.", { status: 503, code: "ERP_SERVICE_KEY_MISSING" });
  return key;
}

async function apiRequest(path, { method = "GET", body, auth = "dispatch", idempotencyKey } = {}) {
  const headers = { Accept: "application/json" };
  if (auth === "dispatch" && dispatchKey()) headers.Authorization = `Bearer ${dispatchKey()}`;
  else headers["x-service-key"] = serviceKey();
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  let raw;
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    raw = await response.text();
  } catch (error) {
    const timedOut = controller.signal.aborted || error?.name === "AbortError";
    throw new DispatchApiError(timedOut ? (method === "GET" ? "Dispatch ERP lookup timed out. Try again shortly." : "Dispatch ERP request timed out; the write outcome is unknown.") : "Dispatch ERP could not be reached.", {
      status: 502,
      code: timedOut ? "DISPATCH_TIMEOUT" : "DISPATCH_UNREACHABLE",
      unknownOutcome: method !== "GET",
    });
  } finally {
    clearTimeout(timeout);
  }

  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw ? { message: raw.slice(0, 500) } : null; }
  if (!response.ok) {
    const message = parsed?.error || parsed?.message || `Dispatch ERP returned HTTP ${response.status}.`;
    throw new DispatchApiError(String(message).slice(0, 1000), {
      status: response.status,
      body: parsed,
      code: `DISPATCH_HTTP_${response.status}`,
      unknownOutcome: method !== "GET" && response.status >= 500,
    });
  }
  return { status: response.status, body: parsed };
}

function queryString(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values || {})) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

async function pagedDispatchList(resource, filters = {}) {
  const pageSize = Math.min(500, Number(filters.pageSize) || 500);
  const rows = [];
  for (let page = Number(filters.page) || 1; page <= 20; page += 1) {
    const result = await apiRequest(`${resource}${queryString({ ...filters, page, pageSize })}`);
    const data = Array.isArray(result.body?.data) ? result.body.data : [];
    rows.push(...data);
    if (data.length < pageSize || (result.body?.total != null && rows.length >= Number(result.body.total))) break;
  }
  return rows;
}

export async function listDispatchOrders(filters = {}) {
  return pagedDispatchList("/api/dispatch-service/orders", filters);
}

export async function getDispatchOrder(id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  try { return (await apiRequest(`/api/dispatch-service/orders/${numeric}`)).body || null; }
  catch (error) { if (error.status === 404) return null; throw error; }
}

export async function listDispatchTransactions(filters = {}) {
  return pagedDispatchList("/api/dispatch-service/transactions", filters);
}

export async function getDispatchTransaction(challanNo) {
  if (!String(challanNo || "").trim()) return null;
  try { return (await apiRequest(`/api/dispatch-service/transactions/${encodeURIComponent(String(challanNo).trim())}`)).body || null; }
  catch (error) { if (error.status === 404) return null; throw error; }
}

export async function checkDispatchDuplicate(values = {}) {
  try { return (await apiRequest(`/api/dispatch-service/check-duplicate${queryString(values)}`)).body || null; }
  catch (error) {
    if ([404, 405].includes(error.status)) return null;
    throw error;
  }
}

export async function findErpJobCards(search) {
  const term = String(search || "").trim();
  if (!term) return [];
  const read = async path => {
    const result = await apiRequest(path, { auth: "service" });
    if (!Array.isArray(result.body)) throw new DispatchApiError("ERP job lookup returned an invalid response.");
    return result.body;
  };
  let cards = uniqueJobCards(await read(`/api/job-cards?search=${encodeURIComponent(term)}`));
  const number = /^\d+$/.test(term) ? Number(term) : null;
  if (number && !cards.some(card => card.jobCardNumber === number)) {
    cards = uniqueJobCards([...cards.map(card => card.raw), ...await read('/api/job-cards')]);
  }
  return cards.filter(card => !number || card.jobCardNumber === number).map(card => ({
    ...card.raw, jobCardNumber: card.jobCardNumber, clientName: card.clientName,
  }));
}

export async function findFmsEntries({ jobNo, serialNumber, voucherDate } = {}) {
  if (jobNo && /^\d+$/.test(String(jobNo))) {
    const result = await apiRequest(`/api/fms-service/entries/${encodeURIComponent(String(jobNo))}`);
    return Array.isArray(result.body) ? result.body : [];
  }
  if (!serialNumber) return [];
  const year = Number(String(voucherDate || "").slice(0, 4));
  const month = Number(String(voucherDate || "").slice(5, 7));
  const fyYear = Number.isInteger(year) && year > 2000 ? year - (month < 4 ? 1 : 0) : null;
  if (!fyYear) return [];
  const cacheKey = String(fyYear);
  const cache = globalThis.__dispatchFmsYearCache ||= new Map();
  let cached = cache.get(cacheKey);
  if (!cached || Date.now() - cached.at > 60_000) {
    const entries = [];
    for (let page = 1; page <= 20; page += 1) {
      const result = await apiRequest(`/api/fms-service/entries${queryString({ fyStart: `${fyYear}-04-01`, fyEnd: `${fyYear + 1}-03-31`, page, pageSize: 500 })}`);
      const data = Array.isArray(result.body?.data) ? result.body.data : [];
      entries.push(...data);
      const total = Number(result.body?.total || 0);
      if (total > 10_000) throw new DispatchApiError("FMS fiscal-year entry count exceeds the safe serial lookup limit.", { status: 503, code: "FMS_LOOKUP_LIMIT" });
      if (data.length < 500 || entries.length >= total) break;
    }
    cached = { at: Date.now(), entries };
    cache.set(cacheKey, cached);
  }
  return cached.entries.filter((entry) => String(entry.serialNumber) === String(serialNumber));
}

function cleanPayload(payload) {
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined && value !== null));
}

export function dispatchWritesEnabled() {
  return String(process.env.DISPATCH_WRITE_ENABLED || "").toLowerCase() === "true";
}

export function dispatchWriteMode() {
  return String(process.env.ERP_DISPATCH_WRITE_MODE || "legacy-batch").trim().toLowerCase();
}

export async function recordDispatchPayloads(payloads, { idempotencyKey = randomUUID() } = {}) {
  if (!dispatchWritesEnabled()) throw new DispatchApiError("Dispatch ERP writes are disabled. Set DISPATCH_WRITE_ENABLED=true only after report-only validation.", { status: 503, code: "DISPATCH_WRITES_DISABLED" });
  const entries = (payloads || []).map(cleanPayload);
  if (!entries.length) throw new DispatchApiError("No dispatch payload was supplied.", { status: 400, code: "EMPTY_DISPATCH_PAYLOAD" });
  const mode = dispatchWriteMode();
  if (mode === "legacy-batch") {
    const result = await apiRequest("/api/dispatch/record", { method: "POST", auth: "service", body: { entries }, idempotencyKey });
    return { mode, status: result.status, body: result.body };
  }
  if (mode !== "service") throw new DispatchApiError(`Unknown ERP_DISPATCH_WRITE_MODE “${mode}”.`, { status: 503, code: "UNKNOWN_WRITE_MODE" });
  if (entries.length !== 1) throw new DispatchApiError("The dispatch-service transaction contract accepts one item per unique challan and cannot safely represent this split/multi-item write. Use the verified batch contract.", { status: 409, code: "UNSUPPORTED_MULTI_LINE_CONTRACT" });
  const result = await apiRequest("/api/dispatch-service/transactions", { method: "POST", body: entries[0], idempotencyKey });
  return { mode, status: result.status, body: result.body };
}

export async function verifyDispatchPayloads(payloads, options = {}) {
  const verified = [];
  const missing = [];
  for (const payload of payloads || []) {
    let transactions = await listDispatchTransactions({ challanNo: payload.challanNo });
    if (!transactions.length) {
      const single = await getDispatchTransaction(payload.challanNo);
      if (single) transactions = [single];
    }
    const match = transactions.find((transaction) => transactionMatchesPayload(transaction, payload, options));
    if (match) verified.push(match);
    else missing.push(payload);
  }
  return { complete: missing.length === 0 && verified.length === (payloads || []).length, verified, missing };
}

export async function lookupCandidatesForLine(line) {
  line = dispatchSourceReferences(line);
  const orders = [];
  const add = (items) => { for (const item of items || []) if (item && !orders.some((order) => String(order.id) === String(item.id))) orders.push(item); };
  const overrideOrderId = line.overrides?.values?.orderId;
  const serial = String(line.overrides?.values?.serialReference || line.serialReference || "").match(/\d+/)?.[0];
  const job = String(line.overrides?.values?.jobCardNo || line.jobReference || "").match(/\d+/)?.[0];
  if (overrideOrderId) add([await getDispatchOrder(overrideOrderId)]);
  const jobEntries = await findFmsEntries({ jobNo: job, serialNumber: serial, voucherDate: line.voucherDate });
  if (job) add(await listDispatchOrders({ jobCardNo: job }));
  if (!job) for (const jobNo of [...new Set(jobEntries.map((entry) => entry.jobNo).filter(Boolean))].slice(0, 10)) add(await listDispatchOrders({ jobCardNo: jobNo }));
  if (line.partyName) add(await listDispatchOrders({ partyName: line.partyName }));
  const jobCards = job ? await findErpJobCards(job) : [];
  return { orders, jobCards, jobEntries };
}
