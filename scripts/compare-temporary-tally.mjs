import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeDispatchText } from "../src/lib/dispatch-rules.mjs";

const sourcePath = process.argv[2];
if (!sourcePath) throw new Error("Usage: node --env-file=.env.local scripts/compare-temporary-tally.mjs <Tally JSON path>");

const raw = await readFile(sourcePath);
const exportData = JSON.parse(raw.toString("utf8"));
const vouchers = Array.isArray(exportData.Vouchers) ? exportData.Vouchers : [];
const tallyItems = (exportData["Stock Items"] || []).map((item) => item.Name).filter(Boolean);
const tallyLedgers = (exportData.Ledgers || []).map((ledger) => ledger.Name).filter(Boolean);
const voucherTypes = Object.fromEntries([...new Set(vouchers.map((voucher) => voucher["Voucher Type"] || "Unknown"))]
  .map((type) => [type, vouchers.filter((voucher) => (voucher["Voucher Type"] || "Unknown") === type).length]));
const dispatchVouchers = vouchers.filter((voucher) => /^(delivery note|sales|sales invoice|invoice)$/i.test(String(voucher["Voucher Type"] || "").trim()));
const lineKeys = ["Inventory Entries", "All Inventory Entries", "InventoryEntries", "ALLINVENTORYENTRIES.LIST", "Lines", "Items"];
const voucherLines = (voucher) => lineKeys.flatMap((key) => Array.isArray(voucher[key]) ? voucher[key] : []);

const baseUrl = String(process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL || "https://parasfms.replit.app").replace(/\/$/, "");
const serviceKey = String(process.env.ERP_AUTH_SERVICE_KEY || "").trim();
if (!serviceKey) throw new Error("ERP_AUTH_SERVICE_KEY is needed for the read-only comparison.");
const orders = [];
const pageSize = 500;
let expectedTotal = null;
for (let page = 1; page <= 100; page += 1) {
  const response = await fetch(`${baseUrl}/api/dispatch-service/orders?page=${page}&pageSize=${pageSize}`, {
    headers: { "x-service-key": serviceKey, Accept: "application/json" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`ERP dispatch orders returned HTTP ${response.status} on page ${page}.`);
  const body = await response.json();
  if (!Array.isArray(body.data)) throw new Error(`ERP dispatch orders page ${page} did not contain a data array.`);
  expectedTotal = Number(body.total ?? expectedTotal);
  orders.push(...body.data);
  if (orders.length >= expectedTotal || body.data.length < pageSize) break;
}
if (orders.length < expectedTotal) throw new Error(`ERP order comparison stopped at ${orders.length} of ${expectedTotal} orders.`);

const erpItemNames = new Set(orders.map((order) => normalizeDispatchText(order.itemName)).filter(Boolean));
const erpPartyNames = new Set(orders.map((order) => normalizeDispatchText(order.partyName)).filter(Boolean));
const uniqueTallyItems = new Set(tallyItems.map(normalizeDispatchText).filter(Boolean));
const uniqueTallyLedgers = new Set(tallyLedgers.map(normalizeDispatchText).filter(Boolean));
const exactItemNames = [...uniqueTallyItems].filter((name) => erpItemNames.has(name)).length;
const exactPartyNames = [...uniqueTallyLedgers].filter((name) => erpPartyNames.has(name)).length;
const specExampleRefs = [[525, 1255], [370, 896], [413, 1005], [554, 1332], [558, 1338]];
const specExampleLiveChecks = [];
for (const [jobCardNo, serialNumber] of specExampleRefs) {
  const response = await fetch(`${baseUrl}/api/fms-service/entries/${jobCardNo}`, {
    headers: { "x-service-key": serviceKey, Accept: "application/json" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`ERP FMS entries returned HTTP ${response.status} for job ${jobCardNo}.`);
  const entries = await response.json();
  if (!Array.isArray(entries)) throw new Error(`ERP FMS entries for job ${jobCardNo} were not an array.`);
  specExampleLiveChecks.push({
    jobCardNo,
    serialNumber,
    dispatchOrderCount: orders.filter((order) => Number(order.jobCardNo) === jobCardNo).length,
    matchingFmsEntries: entries.filter((entry) => Number(entry.serialNumber) === serialNumber).length,
  });
}

const report = {
  sourceFile: path.basename(sourcePath),
  sourceSha256: createHash("sha256").update(raw).digest("hex"),
  checkedAt: new Date().toISOString(),
  tally: {
    companyCount: (exportData.Companies || []).length,
    ledgerCount: tallyLedgers.length,
    stockItemCount: tallyItems.length,
    voucherCount: vouchers.length,
    voucherTypes,
    dispatchVoucherCount: dispatchVouchers.length,
    dispatchVoucherLineCount: dispatchVouchers.reduce((sum, voucher) => sum + voucherLines(voucher).length, 0),
  },
  erp: { dispatchOrderCount: orders.length, uniqueItemNames: erpItemNames.size, uniquePartyNames: erpPartyNames.size },
  comparison: {
    uniqueTallyStockItemNames: uniqueTallyItems.size,
    exactStockItemNameMatches: exactItemNames,
    uniqueTallyLedgerNames: uniqueTallyLedgers.size,
    exactLedgerPartyNameMatches: exactPartyNames,
  },
  specExampleLiveChecks: {
    source: "Worked examples in DISPAT~1 (1).HTM; these records are not in the temporary Tally JSON.",
    results: specExampleLiveChecks,
  },
  dispatchEntryTestReady: dispatchVouchers.length > 0 && dispatchVouchers.every((voucher) => voucher["Voucher Number"] && voucherLines(voucher).length > 0),
  note: "Master-name matches are read-only evidence only. Dispatch posting requires numbered Delivery Note or Sales vouchers with inventory lines, quantities, and challan references.",
};

const reportPath = path.resolve("reports/temporary-tally-comparison.json");
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ reportPath, tally: report.tally, erp: report.erp, comparison: report.comparison, specExampleLiveChecks: report.specExampleLiveChecks, dispatchEntryTestReady: report.dispatchEntryTestReady }, null, 2));
