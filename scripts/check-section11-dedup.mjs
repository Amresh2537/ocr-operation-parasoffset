import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeDispatchText } from "../src/lib/dispatch-rules.mjs";

const baseUrl = String(process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL || "https://parasfms.replit.app").replace(/\/$/, "");
const key = String(process.env.ERP_AUTH_SERVICE_KEY || "").trim();
if (!key) throw new Error("ERP_AUTH_SERVICE_KEY is needed for the read-only dedup check.");

async function getJson(resource) {
  const response = await fetch(`${baseUrl}${resource}`, {
    method: "GET",
    headers: { "x-service-key": key, Accept: "application/json" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`${resource} returned HTTP ${response.status}.`);
  return { status: response.status, body: await response.json() };
}

const list = await getJson("/api/dispatch-service/transactions?challanNo=543&pageSize=500");
const byChallan = await getJson("/api/dispatch-service/transactions/543");
const duplicate = await getJson("/api/dispatch-service/check-duplicate?challanNo=543&dnNo=POPL%2F716%2F26-27");
const rows = Array.isArray(list.body?.data) ? list.body.data : [];
const directRows = Array.isArray(byChallan.body) ? byChallan.body : byChallan.body ? [byChallan.body] : [];
const matchesLine = (row) => String(row.challanNo) === "543"
  && Number(row.jobCardNo) === 370
  && Number(row.dispatchQty) === 5050
  && normalizeDispatchText(row.itemName) === normalizeDispatchText("VPKO4311 + VPKO4312")
  && String(row.dnNo || "") === "POPL/716/26-27";
const matches = rows.filter(matchesLine).map((row) => ({
  id: row.id,
  challanNo: row.challanNo,
  jobCardNo: row.jobCardNo,
  itemName: row.itemName,
  dispatchQty: row.dispatchQty,
  dnNo: row.dnNo,
  invoiceNo: row.invoiceNo,
}));
const report = {
  checkedAt: new Date().toISOString(),
  mode: "READ_ONLY_GET",
  erpWritesAttempted: 0,
  target: { document: "POPL/716/26-27", line: 2, challanNo: "543", jobCardNo: 370, dispatchQty: "5050" },
  listHttpStatus: list.status,
  directHttpStatus: byChallan.status,
  duplicateHttpStatus: duplicate.status,
  returnedForChallan: rows.length,
  matchingTransactions: matches,
  id2502Found: matches.some((row) => Number(row.id) === 2502),
  id2502ConfirmedByDirectGet: directRows.some((row) => Number(row.id) === 2502 && matchesLine(row)),
  duplicateCheck: {
    challanExists: Boolean(duplicate.body?.challanExists),
    dnExists: Boolean(duplicate.body?.dnExists),
    invoiceExists: Boolean(duplicate.body?.invoiceExists),
  },
};
const reportPath = path.resolve("reports/dispatch-section11-live-dedup.json");
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ reportPath, ...report }, null, 2));
