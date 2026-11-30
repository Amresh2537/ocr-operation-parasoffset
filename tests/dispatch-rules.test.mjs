import assert from "node:assert/strict";
import test from "node:test";
import { dispatchReferences } from "../bridge/tally.mjs";
import { evaluateDispatchRules, splitChallanNumbers, transactionsCoveredByPayloads, transactionMatchesPayload } from "../src/lib/dispatch-rules.mjs";

const source = {
  voucherTypeName: "Delivery Note", voucherNumber: "POPL/716/26-27", voucherDate: "2026-08-01",
  partyName: "VEE PEE CREATIONS PVT LTD", challanNo: "543", jobReference: "525", serialReference: "1255",
  itemName: "PRINTED SHEETS", description: "S.No 1255 JOB:-525", quantity: 6050,
};
const order = { id: 47, jobCardNo: 525, jobCardId: 781, partyName: "VEE PEE CREATIONS", itemName: "Printed Sheets 5912", itemCode: "5912", poNo: "", orderQty: "10000", pendingQty: "7000", unit: "Nos" };
const fmsEntry = { serialNumber: 1255, jobNo: 525, itemName: "Printed Sheets 5912", poNumber: "" };

const kriglerSource = { voucherNumber: '1372/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-08-07',
  jobReference: '558', serialReference: '1339', challanNo: '571', partyName: 'KRIGLER', itemName: 'MONO CARTON',
  description: 'CEO MAN INTENSE USA 100ML ITEM CODE 1011087 S.No 1339 JOB 558', quantity: 9180 };
const kriglerEntries = [1338, 1339].map((serialNumber, index) => ({ serialNumber, jobNo: 558, jobCardId: 587,
  itemName: 'PM BOX CEO MAN INTENSE PERFUME (100ML) USA', qty: index ? '28000' : '3000', poNumber: '507/26/PO-527, 507/26/PO-585' }));
const kriglerOrders = [3000, 28000].map((quantity, index) => ({ id: 1468 + index, jobCardNo: 558, jobCardId: 587,
  itemName: kriglerEntries[0].itemName, partyName: 'KRIGLER', poNo: index ? '507/26/PO-585' : '507/26/PO-527',
  orderQty: String(quantity), pendingQty: index ? '28000' : '0' }));

test('same-title FMS serials resolve their own allocation instead of a completed sibling order', () => {
  const result = evaluateDispatchRules({ source: kriglerSource, orders: kriglerOrders, jobEntries: kriglerEntries });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].dispatchOrderId, 1469);
  assert.equal(result.payloads[0].dispatchQty, '9180');
});

test('a missing 28000 allocation never falls back to the 3000 sibling or a manual wrong-order override', () => {
  for (const overrides of [{}, { values: { orderId: 1468 } }]) {
    const result = evaluateDispatchRules({ source: kriglerSource, orders: [kriglerOrders[0]], jobEntries: kriglerEntries, overrides });
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.equal(result.payloads.length, 0);
    assert.ok(result.flags.some(flag => /S.No 1339.*28000/.test(flag.reason)));
    assert.equal(result.flags.some(flag => flag.code === 'qty_exceeds_pending'), false);
  }
});

test('a corrected dispatch quantity uses the audited override and still cannot exceed the actual order balance', () => {
  const result = evaluateDispatchRules({ source: kriglerSource, orders: kriglerOrders, jobEntries: kriglerEntries, overrides: { values: { quantity: 9000 } } });
  assert.equal(result.payloads[0].dispatchQty, '9000');
  assert.equal(kriglerSource.quantity, 9180);
  const blocked = evaluateDispatchRules({ source: kriglerSource, orders: kriglerOrders, jobEntries: kriglerEntries, overrides: { values: { quantity: 29000 } } });
  assert.equal(blocked.outcome, 'REVIEW_REQUIRED');
});
test('physical deliveries send counted quantity explicitly and zero-effect readback cannot be marked verified', () => {
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fmsEntry] });
  const payload = result.payloads[0];
  assert.equal(payload.effectiveQty, '6050');
  assert.equal(transactionMatchesPayload({ ...payload, id: 1, effectiveQty: '0' }, payload, { strictDocument: true }), false);
  assert.equal(transactionMatchesPayload({ ...payload, id: 1, effectiveQty: '0' }, payload, { strictDocument: false }), false);
  assert.equal(transactionMatchesPayload({ ...payload, id: 1 }, payload, { strictDocument: true }), true);
});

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

test("a recorded human quantity confirmation changes the rule block to a visible exception", () => {
  const result = evaluateDispatchRules({ source: { ...source, quantity: 7050 }, orders: [order], jobEntries: [fmsEntry], overrides: { confirmQuantityException: true } });
  assert.equal(result.outcome, "READY_TO_POST");
  assert.equal(result.flags.find((flag) => flag.code === "qty_exceeds_pending")?.severity, "visibility");
  assert.ok(result.flags.some((flag) => flag.code === "confirmed_override_written"));
});

test("a complete physical transaction is already recorded per line", () => {
  const transaction = { dnNo: source.voucherNumber, challanNo: "543", jobCardNo: 525, itemName: order.itemName, dispatchQty: "6050", effectiveQty: '6050', id: 2502 };
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fmsEntry], transactions: [transaction] });
  assert.equal(result.outcome, "ALREADY_RECORDED");
});

test("an existing shared-challan transaction is safe only when a known sibling accounts for it", () => {
  const sibling = { challanNo: "543", jobCardNo: 370, itemName: "Printed Sheets 4311", dispatchQty: "5050" };
  const recorded = { ...sibling, id: 2502 };
  assert.equal(transactionsCoveredByPayloads([recorded], [sibling]), true);
  assert.equal(transactionsCoveredByPayloads([recorded], [source]), false);
  assert.equal(transactionsCoveredByPayloads([{ ...recorded, dispatchQty: "5000" }], [sibling]), false);
  assert.equal(transactionsCoveredByPayloads([], [sibling]), false);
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

test("matching priority uses S.No, JOB, LOT and client fallbacks without inventing a split", () => {
  const serialOnly = evaluateDispatchRules({ source: { ...source, jobReference: "" }, orders: [order], jobEntries: [fmsEntry] });
  assert.equal(serialOnly.ruleResult, "sno_alone");
  const invoiceSerialOnly = evaluateDispatchRules({ source: { ...source, voucherTypeName: "Sales", jobReference: "" }, orders: [order], jobEntries: [fmsEntry] });
  assert.equal(invoiceSerialOnly.outcome, "READY_TO_POST");
  assert.equal(invoiceSerialOnly.flags.find((flag) => flag.code === "missing_job_reference_on_invoice")?.severity, "visibility");
  const jobOnly = evaluateDispatchRules({ source: { ...source, serialReference: "", description: "" }, orders: [order] });
  assert.equal(jobOnly.ruleResult, "job_alone");
  const jobWithItem = evaluateDispatchRules({ source: { ...source, serialReference: "", description: "VPKO 5912" }, orders: [{ ...order, itemName: "VPKO 5912" }, { ...order, id: 49, itemName: "VPKO 7777" }] });
  assert.equal(jobWithItem.ruleResult, "job_with_item_disambiguation");
  const lotOnly = evaluateDispatchRules({ source: { ...source, jobReference: "", serialReference: "", description: "", lotReference: "LOT9" }, orders: [{ ...order, lotReference: "LOT9" }] });
  assert.equal(lotOnly.ruleResult, "lot_number");
  const clientOnly = evaluateDispatchRules({ source: { ...source, jobReference: "", serialReference: "", itemName: "UNKNOWN", description: "" }, orders: [{ ...order, itemName: "ANOTHER ITEM" }] });
  assert.equal(clientOnly.ruleResult, "tolerant_client_name");
  const combined = evaluateDispatchRules({ source: { ...source, serialReference: "", description: "S.No 1255 and S.No 896 JOB:-525" }, orders: [order], jobEntries: [fmsEntry] });
  assert.equal(combined.outcome, "REVIEW_REQUIRED");
  assert.ok(combined.flags.some((flag) => flag.code === "ambiguous_split"));
});

test("queue flags reflect source gaps, quantity limits and local consistency conflicts", () => {
  const missingChallan = evaluateDispatchRules({ source: { ...source, challanNo: "" }, orders: [order], jobEntries: [fmsEntry] });
  assert.ok(!missingChallan.flags.some((flag) => flag.code === "missing_chalan"));
  assert.ok(missingChallan.payloads[0].challanNo, 'ERP receives a unique transaction identifier from the document identity');
  const overOrder = evaluateDispatchRules({ source: { ...source, quantity: 10001 }, orders: [order], jobEntries: [fmsEntry] });
  assert.ok(overOrder.flags.some((flag) => flag.code === "qty_exceeds_order"));
  const noOrder = evaluateDispatchRules({ source, orders: [], jobEntries: [] });
  assert.ok(noOrder.flags.some((flag) => flag.code === "missing_dispatch_order"));

  const conflicts = [
    ["SNO_REUSE", "sno_reuse_different_dn", "block"],
    ["ITEM_DIFFERENT_DN", "item_written_under_different_dn", "block"],
    ["DN_QTY_MISMATCH", "dn_invoice_qty_mismatch", "block"],
    ["CHALLAN_DATE_SOFT", "chalan_date_mismatch", "visibility"],
    ["CHALLAN_DATE_HARD", "chalan_date_mismatch", "block"],
    ["DN_MISSING", "dn_referenced_never_written", "block"],
  ];
  for (const [kind, code, severity] of conflicts) {
    const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fmsEntry], localConflicts: [{ kind }] });
    assert.equal(result.flags.find((flag) => flag.code === code)?.severity, severity, kind);
  }
});
