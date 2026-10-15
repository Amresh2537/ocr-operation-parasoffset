import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadImage } from "@napi-rs/canvas";
import { applyPrintingPageHeaders, looksLikePrintingProductionRow, printingJobNumberFromSection, setNumberFromSection } from "../src/lib/printing-page.mjs";
import { normalizeProductionDate, suggestedProductionDate } from "../src/lib/production-date.mjs";
import { rankMachineCandidates } from "../src/lib/machine-matcher.mjs";
import { rowIdentity } from "../src/lib/row-identity.mjs";
import { locatePdfRow } from "../src/lib/pdf-row-location.mjs";
import { productionSubmissionFailure } from "../src/lib/production-submit-error.mjs";
import { partyWarning, referenceWarning } from "../src/lib/production-reference.mjs";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/pdf-extraction/printing-komori-night-2026-08-29.expected.json", import.meta.url)));
const header = { page: fixture.physicalPage, rawText: fixture.header.rawText, machine: fixture.header.machineSource, rawDate: fixture.header.dateSource, shift: fixture.header.shift, printedPageNumber: fixture.header.printedPageNumber };

test("the expected JSON is anchored to the rendered target PDF page", async () => {
  const image = await loadImage(readFileSync(new URL(`../fixtures/pdf-extraction/${fixture.pageImage}`, import.meta.url)));
  assert.ok(image.width >= 1000);
  assert.ok(image.height >= 1600);
  assert.equal(fixture.physicalPage, 4);
  assert.equal(fixture.rows.length, 5);
});

test("page 4 top crop supplies machine, shift, raw date and printed page number", () => {
  const [entry] = applyPrintingPageHeaders([{ page: 4, processType: "PRINTING", sourceRow: "Page 4 Section A Row 1", rawText: "Header: unclear | Section: A Job No 954 Set (125) | Row: ① 9120 x 4 colour 1 set 1A", workDate: null, sourceMachineName: null, shift: null, quantity: 9120 }], [header], { referenceDate: "2026-10-02" });
  assert.equal(entry.sourceMachineName, "Komori GL-37");
  assert.equal(entry.shift, "Night");
  assert.equal(entry.rawHeaderText, fixture.header.rawText);
  assert.equal(entry.printedPageNumber, null);
  assert.equal(entry.workDate, fixture.header.suggestedDate);
  assert.equal(entry.dateNeedsConfirmation, false);
});

test("Komori GL/CL-37 and compact variants resolve to the same ERP machine", () => {
  for (const spelling of ["Komori GL-37", "Komori CL-37", "GL37", "Komori 37"]) {
    assert.equal(rankMachineCandidates([{ id: 37, name: "GL-37" }], spelling).autoSelected?.id, 37);
  }
});

test("026, 26 and '26 yield a plausible confirmed 2026 date", () => {
  for (const source of ["29/08/026", "29/08/26", "29/08/'26"]) assert.equal(normalizeProductionDate(source), "2026-08-29");
  assert.equal(suggestedProductionDate("29-08-026", { referenceDate: "2026-10-02" })?.confirm, false);
  assert.equal(suggestedProductionDate("31/02/026"), null);
  assert.equal(suggestedProductionDate("29/08/019"), null);
});

test("ERP date validation failure records the exact submitted date, payload and validator reason", () => {
  const payload = { operationId: 1, actualMachineId: 37, workDate: fixture.header.suggestedDate, completedQty: fixture.rows[0].quantity };
  const failure = productionSubmissionFailure(payload, { code: 422, body: { message: "workDate must be YYYY-MM-DD" } });
  assert.equal(failure.record.payload.workDate, "2026-08-29");
  assert.equal(failure.record.validatorReason, "workDate must be YYYY-MM-DD");
  assert.match(failure.record.codePath, /pdf-save\.js:saveApprovedEntry/);
  assert.equal(failure.reasonCode, 'date_invalid');
  assert.match(failure.message, /production date/);
  assert.doesNotMatch(failure.message, /YYYY-MM-DD/);
});

test("Set No 125 comes from section, not a child row's 1 set", () => {
  assert.equal(setNumberFromSection("Header: Night | Section: A Job No 954 Set (125) | Row: ① 9120 x 4 colour 1 set"), "125");
  assert.equal(setNumberFromSection("Header: Night | Section: A Job No 954 | Row: ① 9120 x 4 colour 1 set"), null);
  assert.equal(printingJobNumberFromSection("Header: Night | Section: A Job No 954 Set (125) | Row: ① 9120 x 4 colour 1 set"), 954);
  const [entry] = applyPrintingPageHeaders([{ page: 4, processType: "PRINTING", sourceRow: "Page 4 Section A Row 1", rawText: "Header: Night | Section: A Job No 954 Set (125) | Row: ① 9120 x 4 colour 1 set", jobNumber: 125, quantity: 9120 }], [header], { referenceDate: "2026-10-02" });
  assert.equal(entry.jobNumber, 954);
  assert.equal(entry.setNumber, 125);
});

test("Set No and PDF party are secondary evidence, with readable soft warnings", () => {
  assert.equal(referenceWarning("Set No 125", "Surbhi", "Cover"), null);
  assert.match(referenceWarning("VPKO 4441", "Surbhi", "Cover"), /PDF reference.*ERP job/);
  assert.match(partyWarning("Surbhi", "Surabhi"), /primary match/);
});

test("five circled rows inherit A/B/C/D and have stable file/page/section/number IDs", () => {
  for (const expected of fixture.rows) {
    const [entry] = applyPrintingPageHeaders([{ page: 4, processType: "PRINTING", sourceRow: `Page 4 Section ${expected.section} Row ${expected.circledNumber}`, rawText: `Header: Night | Section: ${expected.section} Job No ${expected.jobNumber}${expected.setNumber ? ` Set No ${expected.setNumber}` : ""} | Row: ${expected.quantity} x 4 colour 1 set ${expected.side}`, quantity: expected.quantity, side: null, reference: null, rowTopFraction: expected.rowTopFraction, rowBottomFraction: expected.rowBottomFraction }], [header], { referenceDate: "2026-10-02" });
    assert.equal(entry.sectionLabel, expected.section);
    assert.equal(entry.circledNumber, expected.circledNumber);
    assert.equal(entry.jobNumber, expected.jobNumber);
    assert.equal(entry.setNumber, expected.setNumber);
    assert.equal(entry.side, expected.side);
    assert.equal(rowIdentity({ ...entry, fileName: fixture.sourceFile }), `${fixture.sourceFile}|4|${expected.section.toLowerCase()}|${expected.circledNumber}`);
    assert.equal(looksLikePrintingProductionRow(entry), true);
    const highlight = locatePdfRow([], entry, 1684);
    assert.equal(highlight.method, "extracted position");
    assert.equal(highlight.y, Math.round(1684 * expected.rowTopFraction));
    const verified = locatePdfRow([{ text: `${expected.jobNumber} ${expected.quantity}`, y: 1200 }], entry, 1684);
    assert.equal(verified.y, 1182);
    assert.equal(verified.method, 'text match');
  }
  assert.equal(looksLikePrintingProductionRow({ processType: "PRINTING", rawText: "Header: Night | Row: Hindi maintenance instruction", quantity: null }), false);
  assert.equal(looksLikePrintingProductionRow({ processType: "PRINTING", rawText: "Header: Night | Row: operator crew timing list", quantity: null }), false);
});
