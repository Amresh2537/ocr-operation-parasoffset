# Dispatch follow-up review — 14 December 2026

Read-only live ERP/database inspection from 16:37:26 to 16:37:47 IST. No ERP writes, database mutations, queue resets or historical corrections were performed by this review. The live audit is saved in `output/dispatch-health-20261214/live-audit.json`.

## Findings and corrections

1. The reference usage endpoint failed immediately when concurrent ERP activity changed pagination totals. The live audit encountered this condition once and succeeded after starting a complete new scan. The usage endpoint now retries `ERP_LIST_INCOMPLETE` once, starting from page one. Persistent instability or unrelated failures remain errors, never evidence that a reference is unused. Regression tests cover successful recovery and the bounded failure path.
2. Non-JSON HTML ERP errors could appear as markup in review messages; invoice 2740 retained such a server-error page. The ERP client now substitutes its normal HTTP status message for markup. Status/code and uncertain write outcomes are preserved; writes are never replayed. Existing historical error messages are unchanged.
3. The Save dialog test loader did not resolve the newly introduced reference usage component. Its isolated test now stubs that child while continuing to exercise the actual correction dialog and previous-year selector. The previously failing test file passes.

## Live results and remaining issues

- Worker heartbeat was current and no worker error was recorded. The 21-second inspection did not span a complete worker cycle, so heartbeat advancement was not observed.
- The ledger contained 4,309 ERP transactions. Checks matched 763 primary ERP IDs retained by application source rows with posting attempts. This is not a complete audit of every historical/split ERP transaction.
- No nonzero effective quantity was found in checked invoice-only entries. No binding mismatch was found for completed application rows with retained `linkedDnIds` write payloads. Older records lacking those IDs are outside that binding check.
- Ten source rows remained `VERIFICATION_REQUIRED`. Examples: 2452 had an ERP lookup timeout; 2740 had a server error; 2216, 2294, 2681 and 2830 had missing/ambiguous balance lookups; 2565 referenced ERP transaction 3660 remaining nonbillable. These require verification of the existing intent/ERP result before any further action.
- Ninety checked historical physical transactions had mismatched/zero effective quantities. None of these records was created in the preceding 24 hours. No historical values were changed.
- Seven retained primary IDs were missing from the complete ERP list: 3523, 3404, 3413, 3414, 3478, 3486 and 3489. This scan alone does not establish the reason for absence.
- Three duplicate-looking groups remain candidates, not confirmed duplicate writes; prior source review found multiple items/charge lines sharing legacy ERP fields.
- Current queue invoice 2844 remained held because DN POPL/1552/26-27 lacked exact ERP product/quantity verification. This is a dependency hold, not evidence that replaying the invoice is safe.
- Reference usage currently scans the complete ledger. It inherits the ERP client's 10,000-row cap and can become unavailable when that cap is reached. A future ERP-side reference lookup/index is needed for larger ledgers; partial results must never imply unused references.

This review does not verify the deployed server's exact code revision. Live checks establish stored ERP/database outcomes; local tests establish the reviewed code's behaviour.

Validation: dispatch and client-request suite completed with 875 passing tests, one skipped and zero failures. ESLint passed for changed JavaScript/test files; whitespace checks passed.
