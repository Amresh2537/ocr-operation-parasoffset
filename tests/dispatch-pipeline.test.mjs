import { dispatchProgressFrom } from '../src/lib/dispatch-progress.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dispatchSequenceGaps, dispatchDnStatus, needsDispatchReview } from "../src/lib/dispatch-pipeline.mjs";

test("sequence gaps stay within company, voucher type and financial-year series", () => {
  const doc = (voucherNumber, extra = {}) => ({ companyKey: "paras", voucherTypeName: "Sales", voucherDate: "2026-10-01", voucherNumber, ...extra });
  const result = dispatchSequenceGaps([
    doc("1220/2026-27"), doc("1223/2026-27"), doc("1223/2026-27"),
    doc("1221/2026-27", { companyKey: "other" }),
    doc("1222/2026-27", { voucherTypeName: "Delivery Note" }),
    doc("1221/2025-26"),
    doc("POPL/700/26-27", { voucherTypeName: "Delivery Note" }),
    doc("POPL/702/26-27", { voucherTypeName: "Delivery Note" }),
  ]);
  const sales = result.find(series => series.company === "paras" && series.type === "Sales" && series.suffix === "/2026-27");
  assert.equal(sales.missing, 2);
  assert.deepEqual([sales.gaps[0].from, sales.gaps[0].to], [1221, 1222]);
  const dn = result.find(series => series.prefix === "POPL/");
  assert.equal(dn.missing, 1);
  assert.equal(dn.gaps[0].from, 701);
});

test("sequence report retains large gaps as ranges and makes no boundary assumptions", () => {
  const result = dispatchSequenceGaps([{ voucherNumber: "INV/900" }, { voucherNumber: "INV/1000000" }]);
  assert.equal(result[0].gaps.length, 1);
  assert.equal(result[0].missing, 999099);
  assert.equal(dispatchSequenceGaps([{ voucherNumber: "INV/900" }])[0].missing, 0);
});

test("review completion follows backend outcomes; skips and uncertain writes stay pending", () => {
  assert.equal(needsDispatchReview({ processingState: 'REVIEW_REQUIRED', quantityRole: 'charge_only' }), false);
  for (const processingState of ["POSTED", "ALREADY_RECORDED", "REJECTED", "SOURCE_OPTIONAL"]) assert.equal(needsDispatchReview({ processingState }), false);
  for (const processingState of ["READY_TO_POST", "POSTING", "VERIFICATION_REQUIRED", "REVIEW_REQUIRED", "SOURCE_CHANGED_AFTER_POST"]) assert.equal(needsDispatchReview({ processingState }), true);
});

test("a received DN reference is not presented as a verified ERP link", () => {
  const row = { linkedDnNos: "POPL/700", processingState: "READY_TO_POST" };
  assert.equal(dispatchDnStatus(row), "Pending verification");
  assert.equal(dispatchDnStatus({ ...row, processingState: "POSTED" }), "Verified in ERP");
  assert.equal(dispatchDnStatus({ ...row, processingState: "POSTED", flags: [{ code: "dn_referenced_never_written" }] }), "Needs link review");
});

const routeSource = (await readFile(new URL("../src/app/api/dispatch/pipeline/route.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
function reportHarness(allowed = true) {
  const queries = [];
  const db = { collection(name) { return {
    find(filter, options) {
      const call = { name, filter, options }; queries.push(call);
      return { sort(value) { call.sort = value; return this; }, limit(value) { call.limit = value; return this; }, async toArray() { return [{ _id: "row-1", voucherNumber: "INV/1", processingState: "READY_TO_POST" }]; } };
    },
    aggregate(pipeline) { queries.push({ name, pipeline }); return { async toArray() { return [{ _id: "READY_TO_POST", count: 501 }]; } }; },
  }; } };
  const deps = { dispatchPostingStatus, dispatchProgressFrom, database: async () => db, canAccessDispatch: async () => allowed, dispatchSequenceGaps, errorResponse: error => Response.json({ error: error.message }, { status: 500 }) };
  return { GET: new Function(...Object.keys(deps), `${routeSource}\nreturn GET;`)(...Object.values(deps)), queries };
}

test("pipeline report checks dispatch access before reading the database", async () => {
  const app = reportHarness(false);
  assert.equal((await app.GET(new Request("http://local/api/dispatch/pipeline"))).status, 403);
  assert.equal(app.queries.length, 0);
});

test("pipeline report rejects invalid dates and financial years before querying", async () => {
  const app = reportHarness();
  for (const query of ["date=2026-02-30", "date=invalid", "view=gaps&year=bad"]) {
    assert.equal((await app.GET(new Request(`http://local/api/dispatch/pipeline?${query}`))).status, 400);
  }
  assert.equal(app.queries.length, 0);
});

test("daily counts cover the selected voucher date independently of the displayed rows", async () => {
  const app = reportHarness();
  const body = await (await app.GET(new Request("http://local/api/dispatch/pipeline?date=2026-10-26"))).json();
  assert.deepEqual(app.queries[0].filter, { voucherDate: { $eq: "2026-10-26", $gte: "2026-04-01" }, sourcePresent: true });
  assert.deepEqual(app.queries[1].pipeline[0].$match, { ...app.queries[0].filter, quantityRole: { $ne: 'charge_only' } });
  assert.equal(body.rows.length, 1);
  assert.equal(body.states.READY_TO_POST, 501);
});


test('gap report uses the built-in index instead of sorting full source documents in memory', async () => {
  const app = reportHarness();
  const response = await app.GET(new Request('http://local/api/dispatch/pipeline?view=gaps&year=2026'));
  assert.equal(response.status, 200);
  const query = app.queries[0];
  assert.deepEqual(query.options.hint, { _id: 1 });
  assert.deepEqual(query.sort, { _id: 1 });
  assert.equal(query.limit, 20001);
  assert.equal(query.options.maxTimeMS, 8000);
  assert.ok(query.options.signal instanceof AbortSignal);
  assert.deepEqual(query.filter.voucherDate, { $gte: '2026-04-01', $lt: '2027-04-01' });
  assert.equal(query.options.projection.rawPayload, undefined);
});
