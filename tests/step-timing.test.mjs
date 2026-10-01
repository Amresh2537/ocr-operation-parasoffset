import test from "node:test";
import assert from "node:assert/strict";
import { createStepTimer } from "../src/lib/step-timing.mjs";

test("workflow logs each measured stage and total without source data", () => {
  let time = 100;
  const logs = [];
  const timer = createStepTimer("save", "row-1", (line) => logs.push(JSON.parse(line)), () => time);
  time = 112;
  timer.mark("erp-master-validation");
  time = 125;
  timer.mark("duplicate-check");
  time = 130;
  timer.finish();
  assert.deepEqual(logs.map(({ step, ms }) => [step, ms]), [
    ["erp-master-validation", 12], ["duplicate-check", 13], ["total", 30],
  ]);
  assert.equal(logs[0].event, "pdf_workflow_timing");
});
