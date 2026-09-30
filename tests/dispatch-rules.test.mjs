import assert from "node:assert/strict";
import test from "node:test";
import { dispatchReferences } from "../bridge/tally.mjs";
import { evaluateDispatchRules, splitChallanNumbers } from "../src/lib/dispatch-rules.mjs";

const source = {
  voucherTypeName: "Delivery Note", voucherNumber: "POPL/716/26-27", voucherDate: "2026-08-01",
  partyName: "VEE PEE CREATIONS PVT LTD", challanNo: "543", jobReference: "525", serialReference: "1255",
  itemName: "PRINTED SHEETS", description: "S.No 1255 JOB:-525", quantity: 6050,
};
const order = { id: 47, jobCardNo: 525, jobCardId: 781, partyName: "VEE PEE CREATIONS", itemName: "Printed Sheets 5912", itemCode: "5912", poNo: "", orderQty: "10000", pendingQty: "7000", unit: "Nos" };
const fmsEntry = { serialNumber: 1255, jobNo: 525, itemName: "Printed Sheets 5912", poNumber: "" };

test("extracts Tally dispatch and delivery-note references", () => {
  assert.deepEqual(dispatchReferences("Dispatch Doc No. 543  D.N. No. POPL/716/26-27"), { challanNo: "543", linkedDnNos: "POPL/716/26-27" });
});

test("matches S.No through the FMS serial number instead of order ID", () => {
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fmsEntry] });
  assert.equal(result.ruleResult, "exact_sno_and_job");
  assert.equal(result.outcome, "READY_TO_POST");
  assert.equal(result.payloads[0].itemName, order.itemName);
  assert.equal(result.payloads[0].challanNo, "543");
});

test("holds a quantity above the ERP pending balance", () => {
  const result = evaluateDispatchRules({ source: { ...source, quantity: 7050 }, orders: [order], jobEntries: [fmsEntry] });
  assert.equal(result.outcome, "REVIEW_REQUIRED");
  assert.ok(result.flags.some((flag) => flag.code === "qty_exceeds_pending"));
});

test("a complete physical transaction is already recorded per line", () => {
  const transaction = { challanNo: "543", jobCardNo: 525, itemName: order.itemName, dispatchQty: "6050", id: 2502 };
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fmsEntry], transactions: [transaction] });
  assert.equal(result.outcome, "ALREADY_RECORDED");
});

test("a human quantity split must total the source line and use live ERP orders", () => {
  const secondOrder = { ...order, id: 48, poNo: "PO-SECOND", pendingQty: "3000" };
  const split = evaluateDispatchRules({ source, orders: [order, secondOrder], overrides: { quantitySplits: [{ orderId: 47, quantity: 4000 }, { orderId: 48, quantity: 2050 }] } });
  assert.equal(split.ruleResult, "human_quantity_split");
  assert.equal(split.outcome, "READY_TO_POST");
  assert.deepEqual(split.payloads.map((payload) => payload.dispatchQty), ["4000", "2050"]);

  const incomplete = evaluateDispatchRules({ source, orders: [order, secondOrder], overrides: { quantitySplits: [{ orderId: 47, quantity: 4000 }] } });
  assert.equal(incomplete.outcome, "REVIEW_REQUIRED");
  assert.ok(incomplete.flags.some((flag) => flag.code === "ambiguous_split"));
});

test("keeps the exact joined multi-challan value and flags partial cross-checks", () => {
  const combined = { ...source, challanNo: "640, 641" };
  const result = evaluateDispatchRules({ source: combined, orders: [order], jobEntries: [fmsEntry] });
  assert.deepEqual(splitChallanNumbers(combined.challanNo), ["640", "641"]);
  assert.equal(result.payloads[0].challanNo, "640, 641");
  assert.ok(result.flags.some((flag) => flag.code === "multi_chalan"));
  const conflict = evaluateDispatchRules({ source: combined, orders: [order], jobEntries: [fmsEntry], localConflicts: [{ kind: "MULTI_CHALLAN_PARTIAL" }] });
  assert.equal(conflict.outcome, "REVIEW_REQUIRED");
  assert.ok(conflict.flags.some((flag) => flag.code === "multi_chalan_dedup_gap"));
});

test("holds an invoice whose linked DN has not been written", () => {
  const invoice = { ...source, voucherTypeName: "Sales", voucherNumber: "1290/2026-27", linkedDnNos: "543" };
  const result = evaluateDispatchRules({ source: invoice, orders: [order], jobEntries: [fmsEntry], localConflicts: [{ kind: "DN_PENDING" }] });
  assert.equal(result.outcome, "REVIEW_REQUIRED");
  assert.ok(result.flags.some((flag) => flag.code === "dn_referenced_never_written"));
});
