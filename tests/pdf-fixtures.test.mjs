import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import cases from "../fixtures/pdf-extraction/cases.json" with { type: "json" };
import { normalizeProductionDate } from "../src/lib/production-date.mjs";
import { rankOperationCandidates } from "../src/lib/operation-matcher.mjs";
import { chooseMachine } from "../src/lib/production-auto-match.js";
import { findErpDuplicate, productionDuplicateKey } from "../src/lib/production-duplicate.mjs";

function field(text, label) {
  return text.match(new RegExp(`(?:^|\\n)${label}:\\s*([^\\n]+)`))?.[1]?.trim() || null;
}

for (const sample of cases) {
  test(`${sample.group}: ${sample.name} synthetic PDF reads, matches, dates and deduplicates`, async () => {
    const file = await readFile(new URL(`../fixtures/pdf-extraction/${sample.name}.pdf`, import.meta.url));
    const document = await getDocument({ data: new Uint8Array(file), useSystemFonts: true }).promise;
    assert.equal(document.numPages, 1);
    const page = await document.getPage(1);
    const text = (await page.getTextContent()).items.map((item) => item.str).join("\n");
    const extracted = {
      processType: field(text, "PROCESS"), sourceMachineName: field(text, "MACHINE"),
      workDate: normalizeProductionDate(field(text, "DATE")),
      jobCardNumber: Number(field(text, "JOB CARD")), quantity: Number(field(text, "QTY")),
    };
    assert.equal(extracted.processType, sample.process);
    assert.equal(extracted.workDate, normalizeProductionDate(sample.date));
    assert.equal(extracted.quantity, sample.quantity);
    const match = rankOperationCandidates([{ operationId: 1, operationName: sample.erpOperation }], {
      ...extracted, filename: `${sample.name}.pdf`, group: sample.group,
    });
    assert.equal(match.confidence, "high");
    assert.equal(match.autoSelected.operationId, 1);
    const machine = chooseMachine([{ id: 1, name: sample.erpMachine }], extracted.sourceMachineName);
    assert.equal(machine?.id, 1);
    const candidate = { ...extracted, selectedOperationId: 1, actualMachineId: machine.id };
    assert.ok(productionDuplicateKey(candidate));
    assert.ok(findErpDuplicate([{ workDate: candidate.workDate, completedQty: candidate.quantity, actualMachineId: 1 }], candidate));
    assert.equal(findErpDuplicate([{ workDate: candidate.workDate, completedQty: candidate.quantity + 1, actualMachineId: 1 }], candidate), null);
  });
}
