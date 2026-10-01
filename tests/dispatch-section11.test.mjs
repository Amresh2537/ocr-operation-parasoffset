import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { evaluateSection11Fixture } from "../scripts/dry-run-dispatch-section11.mjs";
import { evaluateDispatchRules } from "../src/lib/dispatch-rules.mjs";

const fixture = JSON.parse(await readFile(new URL("../fixtures/dispatch-section11.json", import.meta.url), "utf8"));
const report = evaluateSection11Fixture(fixture);

test("Section 11: all six document lines match the expected rule, flags and outcome", () => {
  assert.deepEqual(report.summary, { lines: 6, passed: 6, failed: 0, ownerDecisionsPending: 1 }, JSON.stringify(report.results.filter((row) => !row.matchesFixtureExpectation), null, 2));
  assert.equal(report.erpWritesAttempted, 0);
  assert.ok(report.results.every((row) => !row.api_call?.sent));
});

test("Section 11: same delivery note can hold one line and recognise a different line as recorded", () => {
  const [held, recorded] = report.results;
  assert.equal(held.document, recorded.document);
  assert.equal(held.outcome, "REVIEW_REQUIRED");
  assert.equal(held.api_call.body.entries[0].dispatchQty, "6050");
  assert.equal(recorded.outcome, "ALREADY_RECORDED");
  assert.equal(recorded.api_call.wouldSendIfWritesEnabled, false);
});

test("Section 11: invoice line without anchors is held despite a resolved item-code/PO match", () => {
  const line = report.results[4];
  assert.equal(line.matchedRuleNumber, 5);
  assert.equal(line.outcome, "REVIEW_REQUIRED");
  assert.equal(line.api_call.body.entries[0].itemName, "MONO CARTON 1013496");
  assert.equal(line.api_call.wouldSendIfWritesEnabled, false);
});

test("Section 11 invoice line 3 policy can switch from review to post with visibility", () => {
  const document = fixture.documents[1];
  const line = document.lines[2];
  const source = { ...line.source, voucherTypeName: document.voucherTypeName, voucherNumber: document.voucherNumber, voucherDate: document.voucherDate, partyName: document.partyName, challanNo: document.challanNo, poNumber: document.poNumber };
  const review = evaluateDispatchRules({ source, orders: line.orders, jobEntries: line.jobEntries, missingJobInvoiceMode: "review" });
  const visibility = evaluateDispatchRules({ source, orders: line.orders, jobEntries: line.jobEntries, missingJobInvoiceMode: "visibility" });
  assert.equal(review.outcome, "REVIEW_REQUIRED");
  assert.equal(review.flags.find((flag) => flag.code === "missing_job_reference_on_invoice")?.severity, "block");
  assert.equal(visibility.outcome, "READY_TO_POST");
  assert.equal(visibility.flags.find((flag) => flag.code === "missing_job_reference_on_invoice")?.severity, "visibility");
  assert.deepEqual(visibility.payloads, review.payloads);
});

test("Section 11: two same-item PO orders require an explicit split before any payload is ready", () => {
  const line = fixture.documents[1].lines[3];
  const document = fixture.documents[1];
  const source = { ...line.source, voucherTypeName: document.voucherTypeName, voucherNumber: document.voucherNumber, voucherDate: document.voucherDate, partyName: document.partyName, challanNo: document.challanNo, poNumber: document.poNumber };
  assert.equal(report.results[5].api_call, null);
  const split = evaluateDispatchRules({ source, orders: line.orders, jobEntries: line.jobEntries, overrides: { quantitySplits: [{ orderId: 1205, quantity: 2000 }, { orderId: 1206, quantity: 1402 }] } });
  assert.equal(split.ruleResult, "human_quantity_split");
  assert.equal(split.outcome, "READY_TO_POST");
  assert.deepEqual(split.payloads.map((payload) => payload.dispatchQty), ["2000", "1402"]);
  assert.ok(split.flags.some((flag) => flag.code === "confirmed_override_written"));
});

test("a contradictory S.No and JOB cannot silently fall back to a different order", () => {
  const source = { voucherTypeName: "Delivery Note", voucherNumber: "DN-1", voucherDate: "2026-08-01", challanNo: "543", itemName: "BOX", quantity: 10, serialReference: "1005", jobReference: "999" };
  const orders = [{ id: 1, jobCardNo: 413, itemName: "BOX", pendingQty: 20 }, { id: 2, jobCardNo: 999, itemName: "BOX", pendingQty: 20 }];
  const result = evaluateDispatchRules({ source, orders, jobEntries: [{ serialNumber: 1005, jobNo: 413, itemName: "BOX" }] });
  assert.equal(result.outcome, "REVIEW_REQUIRED");
  assert.equal(result.payloads.length, 0);
  assert.ok(result.flags.some((flag) => flag.code === "sno_discrepancy_doc_vs_erp"));
});
