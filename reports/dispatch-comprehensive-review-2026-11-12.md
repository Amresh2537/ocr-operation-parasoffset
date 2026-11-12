# Dispatch comprehensive code review — 12 November 2026

This extends `dispatch-runtime-review-2026-11-12.md`. Validation uses application code with isolated database/ERP mocks, the full regression suite, a production build, and an unauthenticated HTTP smoke test with dispatch writes disabled. No live ERP transaction or production queue state was changed by this review.

## Areas checked

| Area | Checks |
| --- | --- |
| Source ingestion | Repeated receipts, source fingerprints, older ALTERIDs, partial uploads, April date boundary, source removal, cancellation, retained posting history and original accepted snapshots |
| Matching | JOB/S.No/product evidence, ambiguous orders, quantities, existing-record detection, shared challans and competing sibling allocations |
| Duplicate protection | Source identity, repeated voucher number within company/type/year, fresh ERP checks, one transaction per allocation and no automatic resend after uncertainty |
| Amendments | Explicit user approval and note, stale preview/version rejection, original primary-key PATCH, pending quantity, effective-quantity overrides, DN allocation and verified before/after audit |
| Posting/recovery | Voucher lease, source changes during posting, partly accepted batches, per-attempt verification, held siblings and unresolved invoice allocations |
| Automation | Saved administrator authorization, company/generation fencing, stopped workers, queue resume, current/history lanes and report-only source restrictions |
| UI/API | Review form, filters, pagination, dates, history, connection freshness, job lookup, login/access boundaries and security headers |

## Additional fixes in this pass

1. Delivery-note references resolve to canonical company/voucher identities. A voucher number and challan alias for the same DN cannot double its available quantity. Repeated source payloads cannot reuse one ERP transaction as two deliveries. Matching invoice siblings use the same canonical allocation group.
2. The order fallback retains sibling context. It cannot bypass ambiguous allocation between identical delivery lines.
3. Rule-level duplicate matching, batch settlement and later verification allocate ERP transactions one-to-one. An earlier verified sibling reserves its transaction when another line from the same attempt is checked after a partial response. Verification performs reads only.
4. Connection freshness uses the latest valid server receipt, attempt or contact timestamp. An old heartbeat does not make newly received data appear offline; an actual failed health status remains visible.
5. Typed JOB numbers normalize leading zeros before exact ERP comparison.

Regression tests reproduce alias double counting, repeated ERP identity, duplicate settlement after partial acceptance, subsequent verification with an already-posted sibling, stale DN data, ambiguous notes, fallback allocation, fresh receipts with old heartbeat times and padded job numbers.

## Validation

- Complete suite: **1,275 passed, 4 skipped, 0 failed**.
- Repository lint: passed.
- Production build: passed, with `DISPATCH_WRITE_ENABLED=false` for the build process.
- Production HTTP smoke: passed (login page, dispatch-route redirects, missing/forged sessions, security headers and cross-site OTP protection). Its temporary local server explicitly disables ERP writes.
- Patch whitespace check: passed.

## Remaining operational work

The changes are local and require deployment. Existing order/challan/DN discrepancies still require real reconciliation and approval. Historical error totals were not rewritten. The bridge does not report a complete Tally source index count, so imported totals cannot establish that every voucher has downloaded. Live ERP PATCH behavior and cross-client atomic version enforcement have not been certified; the supplied ERP contract does not provide a conditional-update guarantee.
