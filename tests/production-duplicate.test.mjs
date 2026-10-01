import test from "node:test";
import assert from "node:assert/strict";
import { duplicateMessage, findErpDuplicate, productionDuplicateKey } from "../src/lib/production-duplicate.mjs";

const candidate = { jobCardNumber: 961, selectedOperationId: 15949, workDate: "2026-08-29", quantity: 5010, actualMachineId: 40 };

test("printing: key uses job card, operation, date, quantity and machine", () => {
  assert.equal(productionDuplicateKey(candidate), "961|15949|2026-08-29|5010|40");
  assert.notEqual(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, quantity: 5009 }));
  assert.notEqual(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, actualMachineId: 41 }));
});

test("post-press: ERP completion duplicate is found before posting", () => {
  const completion = { id: 2502, workDate: "2026-08-29T00:00:00.000Z", completedQty: 5010, actualMachineId: 40, recordedBy: "erp-user-7" };
  assert.equal(findErpDuplicate([completion], candidate)?.id, 2502);
  assert.equal(duplicateMessage(completion), "Already entered on 2026-08-29 by erp-user-7.");
});

test("binding: different operation or quantity is not treated as the same completion", () => {
  const binding = { jobCardNumber: 600, selectedOperationId: 80, workDate: "2026-09-18", quantity: 2700, actualMachineId: 5 };
  assert.equal(findErpDuplicate([{ workDate: "2026-09-18", completedQty: 2600, actualMachineId: 5 }], binding), null);
  assert.notEqual(productionDuplicateKey(binding), productionDuplicateKey({ ...binding, selectedOperationId: 81 }));
});

test("ERP completion without user attribution says unknown user", () => {
  assert.equal(duplicateMessage({ workDate: "2026-09-18" }), "Already entered on 2026-09-18 by unknown user.");
});
