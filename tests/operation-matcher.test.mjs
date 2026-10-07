import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOperation, operationGroup, operationMismatchMessage, rankOperationCandidates } from "../src/lib/operation-matcher.mjs";

const option = (operationId, operationName) => ({ operationId, operationName });

test("printing: punctuation and case aliases select a unique operation", () => {
  assert.equal(normalizeOperation("  OFFSET---Printing! "), "offset printing");
  const match = rankOperationCandidates([option(1, "Offset Printing")], { filename: "printing-v2.pdf", processType: "PRINTING" });
  assert.equal(match.group, "printing");
  assert.equal(match.confidence, "high");
  assert.equal(match.autoSelected.operationId, 1);
});

test("post-press: Spot U.V. auto-selects distinct SPOT UV", () => {
  const match = rankOperationCandidates([option(2, "Spot UV")], { filename: "post-press-v2.pdf", processType: "Spot U.V." });
  assert.equal(match.autoSelected.operationId, 2);
});

test("binding: thread sewing alias selects a unique operation", () => {
  const match = rankOperationCandidates([option(3, "Thread Sewing")], { filename: "binding-v2.pdf", processType: "THREAD_SEWING" });
  assert.equal(match.group, "binding");
  assert.equal(match.autoSelected.operationId, 3);
});

test("fuzzy match offers suggestions without silently selecting medium confidence", () => {
  const match = rankOperationCandidates([option(4, "Lamination"), option(5, "Foiling"), option(6, "Die Cutting")], { filename: "post-press.pdf", processType: "FOILINGG" });
  assert.equal(match.confidence, "medium");
  assert.equal(match.autoSelected, null);
  assert.equal(match.suggestions.length, 3);
  assert.equal(match.suggestions[0].operation.operationId, 5);
});

test("same-name ERP operations stay ambiguous until a reviewer chooses", () => {
  const match = rankOperationCandidates([option(7, "Printing"), option(8, "Printing")], { filename: "printing.pdf", processType: "PRINTING" });
  assert.equal(match.confidence, "high");
  assert.equal(match.ambiguous, true);
  assert.equal(match.autoSelected, null);
});

test("saved reviewer correction selects its ERP operation next time", () => {
  const match = rankOperationCandidates([option(9, "Die Cutting"), option(10, "Foiling")], {
    filename: "post-press.pdf", processType: "BOBST",
    learnedOperationAliases: [{ group: "post_press", sourceKey: "bobst", erpName: "Die Cutting" }],
  });
  assert.equal(match.autoSelected.operationId, 9);
  assert.equal(match.suggestions[0].reason, "Saved reviewer correction");
  assert.equal(operationGroup({ filename: "binding-2.pdf" }), null);
  assert.equal(operationGroup({ filename: "printing.pdf", processType: "SEWING" }), "binding");
});

test("low-confidence explanation names PDF term and available ERP options", () => {
  const operations = [option(11, "Die Cutting"), option(12, "Foiling")];
  const source = { filename: "post-press.pdf", processType: "BOBST" };
  const message = operationMismatchMessage(source, operations, operations[0]);
  assert.match(message, /BOBST/);
  assert.match(message, /Die Cutting, Foiling/);
  assert.match(message, /Reason:/);
});
