import "server-only";
import { equalDispatchSnapshotNumber } from './dispatch-value-policy.mjs';
import { dispatchWirePayload, validateLinkedDnIds } from './dispatch-payload-contract.mjs';

import { randomUUID } from "node:crypto";
import { transactionMatchesPayload, matchingDispatchOrdersForFmsEntry, normalizeDispatchText } from "./dispatch-rules.mjs";
import { dispatchPartyKey, approvedDispatchPartyLookupName, staticDispatchPartyKey } from './dispatch-party-name.mjs';
import { withClientAliases, clientAliasEvidence, parseClientAliases } from './dispatch-client-aliases.mjs';
import { uniqueJobCards } from "./job-card-match.mjs";
import { dispatchSourceReferences } from "../../bridge/dispatch-references.mjs";
import { fmsEntriesForVoucherYear, fmsEntriesForDispatchSource } from './dispatch-fiscal-year.mjs';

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
  const key = String(process.env.ERP_DISPATCH_API_KEY || "").trim() || String(process.env.DISPATCH_API_KEY || "").trim();
  return key;
}

function serviceKey() {
  const key = String(process.env.ERP_AUTH_SERVICE_KEY || "").trim();
  if (!key) throw new DispatchApiError("ERP_AUTH_SERVICE_KEY is not configured for ERP job lookup/batch writes.", { status: 503, code: "ERP_SERVICE_KEY_MISSING" });
  return key;
}

async function executeRequest(path, { method = "GET", body, auth = "dispatch", idempotencyKey, signal } = {}) {
  const headers = { Accept: "application/json" };
  if (['dispatch', 'dispatch-bearer'].includes(auth) && dispatchKey()) headers.Authorization = `Bearer ${dispatchKey()}`;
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
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
    });
    raw = await response.text();
  } catch (error) {
    const timedOut = controller.signal.aborted || signal?.aborted || error?.name === "AbortError";
    throw new DispatchApiError(timedOut ? (method === "GET" ? "Dispatch ERP lookup timed out. Try again shortly." : "Dispatch ERP request timed out; the write outcome is unknown.") : "Dispatch ERP could not be reached.", {
      status: 502,
      code: timedOut ? "DISPATCH_TIMEOUT" : "DISPATCH_UNREACHABLE",
      unknownOutcome: method !== "GET",
    });
  } finally {
    clearTimeout(timeout);
  }

  // The legacy ERP service credential has dispatch read access even where the
  // newer bearer middleware rejects a key. Retry only an explicit GET 401;
  // writes, forbidden responses and uncertain network outcomes are never replayed.
  if (method === 'GET' && response.status === 401 && auth === 'dispatch'
    && dispatchKey() && String(process.env.ERP_AUTH_SERVICE_KEY || '').trim())
    return executeRequest(path, { method, auth: 'service', signal });

  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch {
    // Gateways can return HTML error pages. Keep the HTTP outcome without
    // showing markup in the review UI or saving it as a business error.
    parsed = raw && !/^\s*</.test(raw) ? { message: raw.slice(0, 500) } : null;
  }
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

// Share only overlapping reads. Nothing survives request completion, so ERP
// duplicate checks and post-write verification always obtain fresh responses.
const pendingReads = new Map();
let readGeneration = 0;
async function apiRequest(path, options = {}) {
  // A bounded report must not cancel another caller's shared read.
  if (options.signal && (!options.method || options.method === 'GET')) return executeRequest(path, options);
  if (options.method && options.method !== 'GET') {
    // A GET started before a write can still be pending after that write is
    // acknowledged. Neither post-write reads nor other callers may join it.
    readGeneration++;
    pendingReads.clear();
    try { return await executeRequest(path, options); }
    finally { readGeneration++; pendingReads.clear(); }
  }
  const key = JSON.stringify([readGeneration, baseUrl(), path, options.auth || 'dispatch', dispatchKey(), process.env.ERP_AUTH_SERVICE_KEY]);
  if (!pendingReads.has(key)) {
    const pending = executeRequest(path, options).finally(() => pendingReads.delete(key));
    pendingReads.set(key, pending);
  }
  return pendingReads.get(key);
}

function queryString(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values || {})) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

async function pagedDispatchList(resource, filters = {}, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await readPagedDispatchList(resource, filters, options); }
    catch (error) {
      // Only a changing total is a transient snapshot failure. Repeated IDs,
      // malformed pages, transport failures and writes are never replayed here.
      if (!error.retryableRead || options.signal?.aborted) throw error;
      if (attempt >= 1) {
        error.paginationRetried = true;
        throw error;
      }
    }
  }
}

async function readPagedDispatchList(resource, filters = {}, options = {}) {
  const pageSize = Math.min(500, Number(filters.pageSize ?? 500));
  const startPage = Number(filters.page ?? 1);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || !Number.isSafeInteger(startPage) || startPage < 1 || startPage > 20) {
    throw new DispatchApiError('Invalid ERP pagination parameters.', { status: 400, code: 'ERP_LIST_INVALID' });
  }
  const rows = [];
  const seen = new Set();
  let expectedTotal;
  for (let page = startPage; page <= 20; page += 1) {
    const result = await apiRequest(`${resource}${queryString({ ...filters, page, pageSize })}`, options);
    if (!Array.isArray(result.body?.data)) throw new DispatchApiError('ERP returned an invalid list response; absence cannot be established.', { code: 'ERP_LIST_INVALID' });
    const data = result.body.data;
    const total = result.body.total == null ? null : Number(result.body.total);
    if (total !== null && (!['number', 'string'].includes(typeof result.body.total) || !/^\d+$/.test(String(result.body.total)) || !Number.isSafeInteger(total) || total < 0)) {
      throw new DispatchApiError('ERP returned an invalid list total.', { code: 'ERP_LIST_INVALID' });
    }
    if (total !== null && total > 20 * pageSize) throw new DispatchApiError('ERP list exceeds the safe pagination limit.', { status: 503, code: 'ERP_LIST_LIMIT' });
    if (expectedTotal !== undefined && expectedTotal !== total) throw Object.assign(
      new DispatchApiError('ERP list total changed during pagination; absence cannot be established.', { code: 'ERP_LIST_INCOMPLETE' }),
      { retryableRead: true });
    expectedTotal = total;
    if (result.body.page != null && Number(result.body.page) !== page) throw new DispatchApiError('ERP returned the wrong page; absence cannot be established.', { code: 'ERP_LIST_INCOMPLETE' });
    for (const row of data) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new DispatchApiError('ERP returned an invalid list row.', { code: 'ERP_LIST_INVALID' });
      const key = row.id != null ? `id:${row.id}` : JSON.stringify(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));
      if (seen.has(key)) throw new DispatchApiError('ERP pagination repeated a record; the partial list cannot establish absence.', { code: 'ERP_LIST_INCOMPLETE' });
      seen.add(key);
    }
    rows.push(...data);
    const received = (startPage - 1) * pageSize + rows.length;
    if (total !== null && received > total) throw new DispatchApiError('ERP list row count exceeds its reported total.', { code: 'ERP_LIST_INCOMPLETE' });
    if (total !== null ? received >= total : data.length < pageSize) return rows;
    if (!data.length) throw new DispatchApiError('ERP returned an incomplete list; absence cannot be established.', { code: 'ERP_LIST_INCOMPLETE' });
  }
  throw new DispatchApiError('ERP list exceeds the safe pagination limit; the partial result cannot be used for matching or duplicate checks.', { status: 503, code: 'ERP_LIST_LIMIT' });
}

export async function listDispatchOrders(filters = {}, options = {}) {
  return pagedDispatchList("/api/dispatch-service/orders", filters, options);
}

export async function getClientAliases(name, options = {}) {
  const key = dispatchKey();
  if (!key) throw new DispatchApiError('Configure ERP_DISPATCH_API_KEY for client aliases lookup.', {
    status: 503, code: 'ERP_CLIENT_ALIASES_KEY_MISSING',
  });
  try {
    return (await apiRequest(`/api/client-service/clients/aliases${queryString({ name })}`, { signal: options.signal, auth: 'dispatch-bearer' })).body;
  } catch (error) {
    // A Tally label already explicitly mapped by this project may not be an
    // ERP alias record. Retry only that approved canonical name after a 404.
    const canonical = approvedDispatchPartyLookupName(name);
    if (error.status !== 404 || !canonical) throw error;
    const body = (await apiRequest(`/api/client-service/clients/aliases${queryString({ name: canonical })}`, { signal: options.signal, auth: 'dispatch-bearer' })).body;
    if (!parseClientAliases(body).some(alias => staticDispatchPartyKey(alias) === staticDispatchPartyKey(canonical)))
      throw new DispatchApiError('ERP did not confirm the approved canonical client.', { code: 'ERP_CLIENT_ALIASES_INVALID' });
    return body;
  }
}

export async function getDispatchOrder(id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  try { return (await apiRequest(`/api/dispatch-service/orders/${numeric}`)).body || null; }
  catch (error) { if (error.status === 404) return null; throw error; }
}

// Explicit repair/admin action only. Normal dispatch submission never creates an order.
export async function createDispatchOrder(payload, { idempotencyKey = randomUUID() } = {}) {
  if (!dispatchWritesEnabled()) throw new DispatchApiError('Dispatch ERP writes are disabled.', { status: 503, code: 'DISPATCH_WRITES_DISABLED' });
  if (!Number.isSafeInteger(payload.jobCardNo) || payload.jobCardNo <= 0 || !payload.partyName || !payload.itemName
    || !Number.isFinite(Number(payload.orderQty)) || Number(payload.orderQty) <= 0) throw new DispatchApiError('A verified JOB, buyer, product and order quantity are required.', { status: 400 });
  const result = await apiRequest('/api/dispatch-service/orders', { method: 'POST', body: payload, idempotencyKey });
  if (!Number.isSafeInteger(Number(result.body?.id)) || Number(result.body.id) <= 0) throw new DispatchApiError('ERP order creation response was not verifiable. Check the order list before retrying.', { code: 'ERP_ORDER_UNKNOWN', unknownOutcome: true });
  return result.body;
}

export async function listDispatchTransactions(filters = {}, options = {}) {
  return pagedDispatchList("/api/dispatch-service/transactions", filters, options);
}

// Read the same aggregate displayed by the ERP dispatch form, not the raw FMS
// dispatchQty field (which may not be the form's calculated balance).
export async function readDispatchItemBalance(target) {
  const legacyPreviousYear = target.jobCardId == null;
  if (legacyPreviousYear) {
    // Historical FMS rows have no job-card database ID. /dispatch/pending
    // exposes their raw FMS dispatchQty (often zero), whereas the dispatch form
    // and transaction ledger use the order's calculated dispatch balance.
    const key = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
    const numeric = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
    const party = dispatchPartyKey(target.partyName);
    if (!Number.isSafeInteger(Number(target.jobNo)) || Number(target.jobNo) <= 0 || !party || !key(target.itemName))
      throw new DispatchApiError('The selected historical ERP item identity is incomplete.', { code: 'ERP_BALANCE_INVALID' });
    const itemOrders = (await listDispatchOrders({ jobCardNo: String(target.jobNo) })).filter(order => order.jobCardId == null
      && Number(order.jobCardNo) === Number(target.jobNo) && dispatchPartyKey(order.partyName) === party
      && key(order.itemName) === key(target.itemName));
    const orders = itemOrders.filter(order => (!target.itemCode || !order.itemCode || key(order.itemCode) === key(target.itemCode))
      && (!order.serialNumber || Number(order.serialNumber) === Number(target.serialNumber)));
    if (itemOrders.length) {
      if (orders.length !== 1 || !Number.isSafeInteger(Number(orders[0].id)) || Number(orders[0].id) <= 0)
        throw new DispatchApiError('The selected historical ERP item order balance is missing or ambiguous.', { code: 'ERP_BALANCE_INVALID' });
      const order = orders[0], ordered = numeric(order.orderQty), pending = numeric(order.pendingQty), dispatched = numeric(order.dispatchQty);
      if (!(ordered > 0) || !Number.isFinite(pending) || !(dispatched >= 0) || Math.abs(ordered - pending - dispatched) > 0.000001)
        throw new DispatchApiError('The historical ERP order quantities do not reconcile. Verify the existing order before saving.', { code: 'ERP_BALANCE_INVALID' });
      return { dispatchedQty: dispatched, pendingQty: pending };
    }
    // Some historical items legitimately have no dispatch order. Preserve
    // their native projection; the planner must still reconcile it to history.
  }
  const resource = legacyPreviousYear ? '/api/dispatch/pending' : '/api/dispatch/all-items';
  const { body } = await apiRequest(`${resource}${queryString({ clientName: target.partyName })}`, { auth: 'service' });
  if (!Array.isArray(body)) throw new DispatchApiError('ERP item balances could not be read.', { code: 'ERP_BALANCE_INVALID' });
  const matches = body.filter(row => Number(row.job_card_id) === Number(target.jobCardId)
    && Number(row.job_card_number) === Number(target.jobNo)
    && String(row.item_name).trim() === String(target.itemName).trim()
    && String(row.party_name).trim() === String(target.partyName).trim()
    && (!target.itemCode || (legacyPreviousYear && row.item_code == null) || String(row.item_code || '').trim() === String(target.itemCode).trim()));
  if (matches.length !== 1 || matches[0].dispatched_qty == null || String(matches[0].dispatched_qty).trim() === ''
    || !Number.isFinite(Number(matches[0].dispatched_qty)))
    throw new DispatchApiError('The selected ERP item balance is missing or ambiguous.', { code: 'ERP_BALANCE_INVALID' });
  return { dispatchedQty: Number(matches[0].dispatched_qty), pendingQty: matches[0].pending_qty };
}

function positiveId(value) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)
    throw new DispatchApiError('A positive ERP database ID is required.', { status: 400 });
  return Number(value);
}

export async function getDispatchTransactionById(id) {
  const numeric = positiveId(id);
  try {
    const row = (await apiRequest(`/api/dispatch-service/transactions/by-id/${numeric}`)).body;
    if (!row || Number(row.id) !== numeric) throw new DispatchApiError('ERP returned a different transaction ID.', { code: 'ERP_READBACK_INVALID' });
    return row;
  } catch (error) { if (error.status === 404) return null; throw error; }
}

export async function getFmsEntryById(id) {
  const numeric = positiveId(id);
  try {
    const row = (await apiRequest(`/api/fms-service/entries/by-id/${numeric}`)).body;
    if (!row || Number(row.id) !== numeric) throw new DispatchApiError('ERP returned a different FMS entry ID.', { code: 'ERP_READBACK_INVALID' });
    return row;
  } catch (error) { if (error.status === 404) return null; throw error; }
}

export async function patchFmsSerialNumber(id, serialNumber, { idempotencyKey } = {}) {
  if (!dispatchWritesEnabled()) throw new DispatchApiError('Dispatch ERP writes are disabled.', { status: 503 });
  const numeric = positiveId(id);
  if (!Number.isSafeInteger(serialNumber) || serialNumber <= 0) throw new DispatchApiError('serialNumber must be a positive integer.', { status: 400 });
  try { return await apiRequest(`/api/fms-service/entries/${numeric}/serial-number`, { method: 'PATCH', body: { serialNumber }, idempotencyKey }); }
  finally { globalThis.__dispatchFmsYearCache?.clear(); }
}

// Prefer the documented immutable-ID read. Legacy installations can still
// supply omitted billing/link flags through their native history projection.
export async function readDispatchTransactionDetails(transaction) {
  if (!transaction?.id || !Number.isSafeInteger(Number(transaction.jobCardNo))) throw new DispatchApiError('A verified ERP transaction and JOB are required.', { status: 409 });
  const saved = await getDispatchTransactionById(transaction.id);
  if (saved) {
    const numeric = new Set(['jobCardNo', 'jobCardId', 'dispatchOrderId', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue']);
    const fields = ['challanNo', 'dispatchDate', 'jobCardNo', 'partyName', 'itemName', 'poNo', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue', 'dispatchType', 'invoiceNo', 'dnNo',
      ...['jobCardId', 'dispatchOrderId'].filter(key => transaction[key] != null)];
    if (fields.some(key => numeric.has(key)
      ? !equalDispatchSnapshotNumber(key, saved[key], transaction[key])
      : String(saved[key] ?? '') !== String(transaction[key] ?? '')))
      throw new DispatchApiError('ERP list and primary-key snapshots differ; refresh before verification.', { status: 409, code: 'ERP_HISTORY_CHANGED' });
    if (typeof saved.isBillable === 'boolean' && typeof saved.isAdhoc === 'boolean' && typeof saved.linkedDnNos === 'string') return saved;
  }
  const result = await apiRequest(`/api/dispatch/history${queryString({ jobCardNo: transaction.jobCardNo })}`, { auth: 'service' });
  if (!Array.isArray(result.body)) throw new DispatchApiError('ERP history returned an invalid response.', { code: 'ERP_HISTORY_INVALID' });
  const matches = result.body.filter(row => String(row.id) === String(transaction.id));
  if (matches.length !== 1) throw new DispatchApiError('ERP transaction history could not be uniquely verified.', { status: 409 });
  const row = matches[0];
  const fields = { challanNo: 'challan_no', dispatchDate: 'dispatch_date', jobCardNo: 'job_card_no', partyName: 'party_name',
    itemName: 'item_name', poNo: 'po_no', dispatchQty: 'dispatch_qty', effectiveQty: 'effective_qty', rate: 'rate',
    jobValue: 'job_value', dispatchType: 'dispatch_type', invoiceNo: 'invoice_no', dnNo: 'dn_no' };
  const numbers = new Set(['jobCardNo', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue']);
  if (Object.entries(fields).some(([key, native]) => numbers.has(key)
    ? !equalDispatchSnapshotNumber(key, transaction[key], row[native])
    : String(transaction[key] ?? '') !== String(row[native] ?? ''))
    || typeof row.is_billable !== 'boolean' || typeof row.is_adhoc !== 'boolean'
    || (row.linked_dn_nos != null && typeof row.linked_dn_nos !== 'string'))
    throw new DispatchApiError('ERP service and history snapshots differ; refresh before verifying the update.', { status: 409, code: 'ERP_HISTORY_CHANGED' });
  return { ...transaction, linkedDnNos: row.linked_dn_nos || '', isBillable: row.is_billable, isAdhoc: row.is_adhoc };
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

export async function findErpJobCards(search, options = {}) {
  const term = String(search || "").trim();
  if (!term) return [];
  const read = async path => {
    const result = await apiRequest(path, { ...options, auth: "service" });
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

// FMS sorts equal dates unstably, so changing the offset/page size cannot
// always recover a year. Date filters are inclusive. Bisect into disjoint
// ranges until every range fits in one response, then prove year completeness.
async function completeFmsYearByDate(fyYear) {
  const from = `${fyYear}-04-01`, to = `${fyYear + 1}-03-31`;
  let requests = 0;
  const incomplete = message => new DispatchApiError(message, { code: 'ERP_LIST_INCOMPLETE' });
  async function read(start, end, pageSize = 500) {
    if (++requests > 64) throw incomplete('FMS date recovery exceeded its bounded read budget. No partial year was accepted.');
    const { body } = await apiRequest(`/api/fms-service/entries${queryString({ fyStart: start, fyEnd: end, page: 1, pageSize })}`);
    if (!Array.isArray(body?.data) || !['number', 'string'].includes(typeof body.total)
      || !/^\d+$/.test(String(body.total)) || !Number.isSafeInteger(Number(body.total))
      || Number(body.total) > 10000 || (body.page != null && Number(body.page) !== 1))
      throw incomplete('FMS date recovery requires a valid complete-list total and first-page response.');
    if (body.data.length > Math.min(pageSize, Number(body.total))) throw incomplete('FMS date response exceeds its reported count.');
    const ids = body.data.map(row => row && typeof row === 'object' && !Array.isArray(row) && row.id != null ? String(row.id) : null);
    if (ids.includes(null) || new Set(ids).size !== ids.length) throw incomplete('FMS date response has missing or repeated record IDs.');
    return { rows: body.data, total: Number(body.total) };
  }
  async function scan(start, end, page) {
    if (page.total <= 500) {
      if (page.rows.length !== page.total) throw incomplete('FMS date range is incomplete; no partial year was accepted.');
      return page.rows;
    }
    if (start === end) throw incomplete('More than 500 FMS records share one date. A stable ERP pagination contract is required.');
    const first = Date.parse(start), last = Date.parse(end);
    const mid = first + Math.floor((last - first) / 86400000 / 2) * 86400000;
    const leftEnd = new Date(mid).toISOString().slice(0, 10);
    const rightStart = new Date(mid + 86400000).toISOString().slice(0, 10);
    const parts = await Promise.allSettled([
      read(start, leftEnd).then(page => scan(start, leftEnd, page)),
      read(rightStart, end).then(page => scan(rightStart, end, page)),
    ]);
    const failed = parts.find(part => part.status === 'rejected');
    if (failed) throw failed.reason;
    const [left, right] = parts.map(part => part.value);
    if (left.length + right.length !== page.total) throw incomplete('FMS date-range totals changed or filters overlap; no partial year was accepted.');
    return [...left, ...right];
  }
  const initial = await read(from, to);
  const rows = await scan(from, to, initial);
  const final = await read(from, to, 1);
  if (final.total !== initial.total || rows.length !== initial.total || new Set(rows.map(row => String(row.id))).size !== rows.length)
    throw incomplete('FMS year changed or repeated IDs across date ranges; no partial year was accepted.');
  return rows;
}

export async function findFmsEntries({ jobNo, serialNumber, voucherDate, itemName, partyName, includePreviousYears = false } = {}) {
  if (jobNo && /^\d+$/.test(String(jobNo))) {
    const result = await apiRequest(`/api/fms-service/entries/${encodeURIComponent(String(jobNo))}`);
    if (!Array.isArray(result.body)) throw new DispatchApiError('FMS returned an invalid job-entry response.', { code: 'FMS_LIST_INVALID' });
    return includePreviousYears ? result.body : fmsEntriesForVoucherYear(result.body, voucherDate);
  }
  if (!serialNumber && !(itemName && partyName)) return [];
  const year = Number(String(voucherDate || "").slice(0, 4));
  const month = Number(String(voucherDate || "").slice(5, 7));
  const fyYear = Number.isInteger(year) && year > 2000 ? year - (month < 4 ? 1 : 0) : null;
  if (!fyYear) return [];
  const cacheKey = JSON.stringify([baseUrl(), dispatchKey(), process.env.ERP_AUTH_SERVICE_KEY, fyYear]);
  const cache = globalThis.__dispatchFmsYearCache ||= new Map();
  let cached = cache.get(cacheKey);
  if (!cached || Date.now() - cached.at > 60_000) {
    let entries, failure;
    // Keep the ordinary scan for older APIs without totals. Once offsets prove
    // unstable, recover by date instead of repeatedly shifting page boundaries.
    for (const pageSize of [500]) {
      try {
        entries = await pagedDispatchList('/api/fms-service/entries', { fyStart: `${fyYear}-04-01`, fyEnd: `${fyYear + 1}-03-31`, pageSize });
        break;
      } catch (error) {
        if (error.code !== 'ERP_LIST_INCOMPLETE') throw error;
        failure = error;
      }
    }
    if (!entries) {
      if (!failure) throw new DispatchApiError('FMS year scan did not complete.', { code: 'ERP_LIST_INCOMPLETE' });
      entries = await completeFmsYearByDate(fyYear);
    }
    cached = { at: Date.now(), entries };
    cache.set(cacheKey, cached);
  }
  return cached.entries.filter(entry => serialNumber ? String(entry.serialNumber) === String(serialNumber)
    : normalizeDispatchText(entry.itemName) === normalizeDispatchText(itemName)
      && dispatchPartyKey(entry.partyName) === dispatchPartyKey(partyName));
}

function cleanPayload(payload) {
  return dispatchWirePayload(payload);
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

// Only the authenticated, explicit manual-submission action uses this method.
// ERP receives the reviewed fields without application matching/preflight rules.
export async function recordManualDispatchPayloads(entries, { idempotencyKey } = {}) {
  if (!dispatchWritesEnabled()) throw new DispatchApiError('ERP writes are disabled.', { status: 503, code: 'DISPATCH_WRITES_DISABLED' });
  const mode = dispatchWriteMode();
  if (mode === 'legacy-batch') {
    const result = await apiRequest('/api/dispatch/record', { method: 'POST', auth: 'service', body: { entries }, idempotencyKey });
    return { mode, ...result };
  }
  if (mode !== 'service' || entries.length !== 1) throw new DispatchApiError('The configured ERP endpoint cannot accept this manual batch.', { status: 400 });
  const result = await apiRequest('/api/dispatch-service/transactions', { method: 'POST', body: entries[0], idempotencyKey });
  return { mode, ...result };
}

// Developer reference: dispatch-api.md §6.4, primary-key PATCH (never POST).
export async function patchDispatchTransaction(id, patch, { idempotencyKey, auth = 'dispatch' } = {}) {
  if (!dispatchWritesEnabled()) throw new DispatchApiError('Dispatch ERP writes are disabled.', { status: 503 });
  if (!['dispatch', 'service'].includes(auth)) throw new DispatchApiError('Unsupported ERP update authentication mode.', { status: 400 });
  id = positiveId(id);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new DispatchApiError('A dispatch update object is required.', { status: 400 });
  const identity = new Set(['challanNo', 'jobCardNo', 'jobCardId']);
  const allowed = new Set(['invoiceNo', 'dnNo', 'linkedDnNos', 'linkedDnIds', 'challanStatus', 'receivedAt', 'dispatchDate', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue', 'dispatchType', 'poNo', 'isBillable', ...identity]);
  if (!Object.keys(patch).length || Object.keys(patch).some(key => !allowed.has(key))) throw new DispatchApiError('Unsupported dispatch update fields.', { status: 400 });
  if (Object.keys(patch).some(key => identity.has(key)) && Object.keys(patch).some(key => !identity.has(key)))
    throw new DispatchApiError('Send identity corrections separately from billing, quantity and document updates.', { status: 400 });
  if ('isBillable' in patch && typeof patch.isBillable !== 'boolean') throw new DispatchApiError('isBillable must be a JSON boolean.', { status: 400 });
  validateLinkedDnIds(patch);
  for (const key of ['jobCardNo', 'jobCardId']) if (key in patch && (!Number.isSafeInteger(patch[key]) || patch[key] <= 0))
    throw new DispatchApiError(`${key} must be a positive integer.`, { status: 400 });
  if ('challanNo' in patch && (typeof patch.challanNo !== 'string' || !patch.challanNo.trim() || patch.challanNo.length > 300))
    throw new DispatchApiError('challanNo must be a nonempty string of at most 300 characters.', { status: 400 });
  return apiRequest(`/api/dispatch-service/transactions/${id}`, { method: 'PATCH', body: patch, idempotencyKey, auth });
}

export async function verifyDispatchPayloads(payloads, options = {}) {
  const verified = [], missing = [];
  const transactionsByChallan = new Map();
  const used = new Set();
  for (const payload of payloads || []) {
    if (!transactionsByChallan.has(payload.challanNo)) {
      let transactions = await listDispatchTransactions({ challanNo: payload.challanNo });
      if (!transactions.length) {
        const single = await getDispatchTransaction(payload.challanNo);
        if (single) transactions = [single];
      }
      transactionsByChallan.set(payload.challanNo, transactions);
    }
    const identity = (transaction, index) => JSON.stringify(transaction.id != null
      ? ['id', String(transaction.id)] : ['row', String(payload.challanNo).trim().toLowerCase(), index]);
    const candidates = transactionsByChallan.get(payload.challanNo);
    const index = candidates.findIndex((transaction, index) => !used.has(identity(transaction, index)) && transactionMatchesPayload(transaction, payload, options));
    if (index >= 0) { used.add(identity(candidates[index], index)); verified.push(candidates[index]); }
    else missing.push(payload);
  }
  return { complete: missing.length === 0 && verified.length === (payloads || []).length, verified, missing };
}

export async function lookupCandidatesForLine(line) {
  if (!dispatchKey()) return lookupCandidatesWithAliases(line);
  return withClientAliases(line.partyName, getClientAliases, () => lookupCandidatesWithAliases(line));
}

async function lookupCandidatesWithAliases(line) {
  line = dispatchSourceReferences(line);
  const orders = [];
  const add = (items) => { for (const item of items || []) if (item && !orders.some((order) => String(order.id) === String(item.id))) orders.push(item); };
  const overrideOrderId = line.overrides?.values?.orderId;
  const serial = String(line.overrides?.values?.serialReference || line.serialReference || "").match(/\d+/)?.[0];
  const job = String(line.overrides?.values?.jobCardNo || line.jobReference || "").match(/\d+/)?.[0];
  const [overrideOrder, jobEntries, jobOrders] = await Promise.all([
    overrideOrderId ? getDispatchOrder(overrideOrderId) : null,
    // FMS is evidence for a printed serial, not a prerequisite for matching
    // an explicit JOB against its dispatch orders. Some valid dispatch JOBs
    // have no FMS entry and that endpoint returns 404 for them.
    serial ? findFmsEntries({ jobNo: job, serialNumber: serial, voucherDate: line.voucherDate, includePreviousYears: Boolean(line.overrides?.previousYearJob) }) : [],
    job ? listDispatchOrders({ jobCardNo: job }) : [],
  ]);
  if (overrideOrder) add([overrideOrder]);
  add(jobOrders);
  const scopedEntries = fmsEntriesForDispatchSource(jobEntries, line);
  const serialTargets = serial ? scopedEntries.filter(entry => Number(entry.serialNumber) === Number(serial) && (!job || Number(entry.jobNo) === Number(job))) : [];
  if (serialTargets.length === 1 && serialTargets[0].jobCardId != null
    && !matchingDispatchOrdersForFmsEntry(serialTargets[0], orders, scopedEntries).length) {
    add(await listDispatchOrders({ jobCardId: serialTargets[0].jobCardId }));
  }
  if (!job) {
    const jobs = [...new Set(jobEntries.map(entry => entry.jobNo).filter(Boolean))].slice(0, 10);
    for (let offset = 0; offset < jobs.length; offset += 3) {
      const groups = await Promise.all(jobs.slice(offset, offset + 3).map(jobCardNo => listDispatchOrders({ jobCardNo })));
      groups.forEach(add);
    }
  }
  // An explicit JOB already limits the admissible order set. Downloading every
  // order for its client adds latency without resolving ambiguity within that
  // job. Keep the broader lookup as a fallback when the targeted read is empty.
  if (!orders.length && line.partyName) {
    // Tally may append a comma/location or use Book where ERP uses Books.
    // Read both complete labels so a nonempty result for an older label does
    // not hide dispatch orders saved under the same client's shorter label.
    const full = String(line.partyName).trim();
    const core = full.split(',')[0].trim();
    const labels = new Set([full, ...(clientAliasEvidence()?.aliases || []), ...(core.length >= 4 ? [core] : [])]);
    for (const label of [...labels]) {
      if (/\bbooks?\b/i.test(label)) labels.add(label.replace(/\bbooks?\b/gi, word => word.toLowerCase() === 'book' ? 'Books' : 'Book'));
    }
    const groups = await Promise.all([...labels].map(partyName => listDispatchOrders({ partyName })));
    groups.forEach(add);
  }
  let jobCards = [];
  // Job-card metadata is displayed only when no dispatch orders were found.
  // Do not download the job-card catalogue on the successful matching path.
  if (!orders.length && job) {
    try { jobCards = await findErpJobCards(job); }
    catch (error) { if (error.status !== 404) throw error; }
  }
  return { orders, jobCards, jobEntries: scopedEntries };
}
