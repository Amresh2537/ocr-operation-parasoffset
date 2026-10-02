import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chooseMachine, jobNumberFromText } from "../src/lib/production-auto-match.js";
import { headerShift, machineMismatchMessage, rankMachineCandidates } from "../src/lib/machine-matcher.mjs";
import { rankOperationCandidates } from "../src/lib/operation-matcher.mjs";

const data = JSON.parse(await readFile(new URL("../fixtures/pdf-extraction/pre-extracted-production-legacy.json", import.meta.url)));
const document = data.documents.find((item) => item.fileName === "post press.pdf");
const machines = [{ id: 11, name: "BOBST DIE CUTTING" }, { id: 12, name: "Komori" }];
const operations = [
  { operationId: 21, operationName: "Die Cutting" },
  { operationId: 22, operationName: "Foiling" },
];

test("post-press-v2 page 1 Night Row 2 uses Job 1924 and Bobst ERP machine #11", () => {
  const row = document.entries.find((entry) => entry.page === 1 && entry.sourceRow === "Page 1 Night Row 2");
  assert.equal(jobNumberFromText(row.rawText), 1924);
  assert.equal(headerShift(row.rawText), "Night");
  assert.equal(chooseMachine(machines, row.sourceMachineName)?.id, 11);
  const match = rankMachineCandidates(machines, row.sourceMachineName);
  assert.equal(match.confidence, "high");
  assert.equal(match.autoSelected.id, 11);
  const operation = rankOperationCandidates(operations, { filename: "post-press-v2.pdf", sourceMachineName: row.sourceMachineName, processType: row.processType, machineId: 11 });
  assert.deepEqual(operation.suggestions.map((item) => item.operation.operationId), [21]);
  assert.equal(operation.autoSelected.operationId, 21);
  assert.match(machineMismatchMessage(row.sourceMachineName, machines[1], machines), /Bobst 102.*Komori.*#12.*different ERP machine ID/);
});

test("page 1 Day Row 2 is Job 373; Night rows independently show 745 and 1924", () => {
  const rows = document.entries.filter((entry) => entry.page === 1);
  const day = rows.find((entry) => entry.sourceRow === "Page 1 Day Row 2");
  const nightOne = rows.find((entry) => entry.sourceRow === "Page 1 Night Row 1");
  const nightTwo = rows.find((entry) => entry.sourceRow === "Page 1 Night Row 2");
  assert.equal(jobNumberFromText(day.rawText), 373);
  assert.equal(jobNumberFromText(nightOne.rawText), 745);
  assert.equal(jobNumberFromText(nightTwo.rawText), 1924);
  assert.equal(headerShift(day.rawText), "Day");
  assert.equal(headerShift(nightTwo.rawText), "Night");
});

test("unknown machine spelling requires review until a unique learned alias exists", () => {
  const unresolved = rankMachineCandidates(machines, "Bbst 102");
  assert.equal(unresolved.autoSelected, null);
  const learned = rankMachineCandidates(machines, "Bbst 102", { learnedMachineAliases: [{ sourceName: "Bbst 102", machineId: 11 }] });
  assert.equal(learned.autoSelected.id, 11);
});
