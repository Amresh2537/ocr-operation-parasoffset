import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateDispatchRules } from "../src/lib/dispatch-rules.mjs";

const fixturePath = new URL("../fixtures/dispatch-section11.json", import.meta.url);
const ruleNumbers = {
  exact_sno_and_job: 1,
  exact_sno_and_job_ambiguous: 1,
  sno_alone: 2,
  job_alone: 3,
  job_with_item_disambiguation: 3,
  lot_number: 4,
  description_itemcode_po: 5,
  tolerant_client_name: 6,
};

export function evaluateSection11Fixture(fixture) {
  const results = fixture.documents.flatMap((document) => document.lines.map((line, index) => {
    const source = {
      voucherTypeName: document.voucherTypeName,
      voucherNumber: document.voucherNumber,
      voucherDate: document.voucherDate,
      partyName: document.partyName,
      challanNo: document.challanNo,
      poNumber: document.poNumber || "",
      sourceLineIndex: index,
      ...line.source,
    };
    const evaluation = evaluateDispatchRules({ source, orders: line.orders, jobEntries: line.jobEntries, transactions: line.transactions });
    const actual = {
      matchedRuleNumber: ruleNumbers[evaluation.ruleResult] ?? null,
      ruleResult: evaluation.ruleResult,
      flags: evaluation.flags,
      outcome: evaluation.outcome,
      api_call: evaluation.payloads.length ? {
        endpoint: "/api/dispatch/record",
        method: "POST",
        body: { entries: evaluation.payloads },
        wouldSendIfWritesEnabled: evaluation.outcome === "READY_TO_POST",
        sent: false,
      } : null,
    };
    const flagCodes = actual.flags.map((flag) => flag.code).sort();
    const expectedFlags = [...line.expected.flags].sort();
    const mismatches = [];
    if (actual.matchedRuleNumber !== line.expected.ruleNumber) mismatches.push(`rule: expected ${line.expected.ruleNumber}, got ${actual.matchedRuleNumber}`);
    if (actual.outcome !== line.expected.outcome) mismatches.push(`outcome: expected ${line.expected.outcome}, got ${actual.outcome}`);
    if (JSON.stringify(flagCodes) !== JSON.stringify(expectedFlags)) mismatches.push(`flags: expected ${expectedFlags.join(", ") || "none"}, got ${flagCodes.join(", ") || "none"}`);
    return {
      document: document.voucherNumber,
      line: index + 1,
      source: { itemName: source.itemName, description: source.description, quantity: source.quantity, jobReference: source.jobReference, serialReference: source.serialReference },
      expected: line.expected,
      ...actual,
      decisionPendingOwner: Boolean(line.expected.decisionPendingOwner),
      matchesFixtureExpectation: mismatches.length === 0,
      mismatches,
    };
  }));
  return {
    mode: "DRY_RUN",
    missingJobInvoiceMode: "review",
    erpWritesAttempted: 0,
    fixtureSource: fixture.source,
    fixtureContext: fixture.context,
    summary: { lines: results.length, passed: results.filter((row) => row.matchesFixtureExpectation).length, failed: results.filter((row) => !row.matchesFixtureExpectation).length, ownerDecisionsPending: results.filter((row) => row.decisionPendingOwner).length },
    results,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.env.DISPATCH_WRITE_ENABLED = "false";
  const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  const report = evaluateSection11Fixture(fixture);
  const reportPath = path.resolve("reports/dispatch-section11-dry-run.json");
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ reportPath, ...report }, null, 2));
  if (report.summary.failed) process.exitCode = 1;
}
