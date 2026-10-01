import test from "node:test";
import assert from "node:assert/strict";
import { dateFromEvidence, normalizeProductionDate, propagateProductionDates } from "../src/lib/production-date.mjs";
import { chooseMachine } from "../src/lib/production-auto-match.js";

test("printing: DD/MM/YY page header becomes ISO on the row", () => {
  const rows = propagateProductionDates([{ page: 1, workDate: null, rawText: "Header: SM-102-10 | Day | 29/8/26 | Section: Job No 961 | Row: 5010 sheets" }]);
  assert.equal(rows[0].workDate, "2026-08-29");
  assert.equal(rows[0].dateSource, "source-evidence");
});

test("post-press: a row date overrides its header date", () => {
  assert.equal(dateFromEvidence("Header: 14/09/2026 | Section: Bobst | Row: Date 15/09/2026 | Counter 700"), "2026-09-15");
});

test("binding: a clear same-page date propagates, an unclear year stays missing", () => {
  const rows = propagateProductionDates([
    { page: 2, workDate: "18/09/2026", rawText: "Header: Astey | Section: A | Row: 2700" },
    { page: 2, workDate: null, rawText: "Header: Astey | Section: B | Row: 1400" },
    { page: 5, workDate: null, rawText: "Header: folding | Date 18/09/[unclear] | Section: C | Row: 4668" },
  ]);
  assert.equal(rows[1].workDate, "2026-09-18");
  assert.equal(rows[1].dateSource, "same-page");
  assert.equal(rows[2].workDate, null);
  assert.equal(rows[2].dateSource, "missing");
});

test("invalid dates and conflicting dates are not guessed", () => {
  assert.equal(normalizeProductionDate("31/02/2026"), null);
  const rows = propagateProductionDates([
    { page: 1, workDate: "01/10/2026", rawText: "Header: 01/10/2026 | Row: A" },
    { page: 1, workDate: "02/10/2026", rawText: "Header: 02/10/2026 | Row: B" },
    { page: 1, workDate: null, rawText: "Header: no date | Row: C" },
  ]);
  assert.equal(rows[2].workDate, null);
});

test("ERP machine is suggested only when its name is unique and PDF machine is absent", () => {
  const machines = [{ id: 1, name: "Astey" }, { id: 2, name: "Bobst" }];
  assert.equal(chooseMachine(machines, null, "", "Astey")?.id, 1);
  assert.equal(chooseMachine(machines, "Unknown", "", "Astey"), null);
  assert.equal(chooseMachine([...machines, { id: 3, name: "Astey" }], null, "", "Astey"), null);
});
