# OCR bulk and group changes — 12 October 2026

## Outcome

The existing individual reviewer/save workflow is preserved. Bulk approval now retains source context and records source issue resolutions consumed by the existing save validator. A new **Automatically process & save group** button prepares and submits reliable documents without opening individual review. Invalid or ambiguous documents remain individually reviewable and do not block valid documents.

The implementation uses the existing ERP matchers, business policies, durable Mongo save queue, per-operation locks, duplicate protection and exact readback. No environment values were changed; no paid OCR or live ERP/database writes were performed.

## Root causes and evidence

See `ocr-bulk-root-cause-2026-10-12.md`, written before implementation. The new source-context regression failed before the fix with `AssertionError: 'Day' !== 'Night'` in `tests/bulk-review.test.mjs:41`. The same regression passes after the fix. Bulk-approved machine aliases previously lacked the issue resolutions required by `unresolvedIssues`; the new route integration test verifies that a bulk-approved alias remains resolved ten minutes later. A separate integration test takes automatic approval through the actual existing save function with mocked ERP POST/readback and verifies SAVED.

Baseline suite: 580 tests, 574 passed, 2 failed, 4 skipped, 4.32 seconds. The two existing failures were missing saved-by summaries in the group UI; both are fixed. Final suite: 594 tests, 590 passed, 0 failed, 4 skipped, 4.63 seconds. More tests are included, so suite duration is not a workflow speed measurement. ESLint passes. Next.js production build passes. `git diff --check` passes.

## Changes by location

| Location | Change |
| --- | --- |
| `src/lib/bulk-review.mjs` | Preserve source header, group/party, operation flags, date and shift confirmation context. |
| `src/lib/batch-approval.mjs`, `src/app/api/entries/bulk-review/route.js` | Shared canonical validation, duplicate checks, source resolution evidence, reusable prevalidation and optimistic update guard. Clear stale warning/group state only on successful approval. |
| `src/lib/automatic-group.mjs`, `src/app/api/entries/groups/process/route.js` | Fresh deterministic card/machine/operation/item selection; confidence/completeness gates; scoped promise caches; transient retries; preparation batches of 20 with a soft time budget; enqueue via existing save service. |
| `src/lib/erp-groups.mjs`, groups read/submit handlers | Load source rows for the selected file instead of full workspace OCR data; retain compact cross-file completion evidence; enrich per-document results. |
| `src/lib/save-queue.mjs` | Isolate queue insert failures; resume unchanged expired pre-write jobs; bounded transient pre-write retries; preserve original uncertainty details; stored document identity and final summary. Never replay durable ERP intent. |
| `src/lib/erp.js`, `src/lib/erp-entry.js`, `src/lib/job-card-match.mjs` | Preserve HTTP/transport classification through failed reads so retry policy can distinguish transient failures from validation holds. POST behavior is unchanged. |
| `src/lib/processing-outcome.mjs`, `src/lib/save-eligibility.mjs`, bulk-save handler | Safe structured document ID/file/group/page/stage/code/message/retry/corrective-action outcomes; summaries; credential-redacted diagnostics and allowlisted logs. Raw upstream objects are not logged. |
| `src/lib/auto-extraction.mjs`, extraction handler/policy | Resume explicitly transient or stale interrupted OCR pages using existing checkpoints and retry limits. Supplied-JSON sources stay excluded. Global OCR lock remains. |
| `src/components/ErpGroups.js`, `src/components/Dashboard.js` | Automatic group action; continue preparation batches; resume/poll save queue; successful/failed/skipped/retried summary; retain final run details after group completes; display all row errors instead of only first/eight. |

## Verification scenarios

| Scenario | Evidence |
| --- | --- |
| Individual document | Existing review/save regressions pass unchanged; actual save service integration also passes with automatic approval. |
| Bulk approval and save | New explicit bulk route test verifies alias resolutions; existing bulk/save integration suites pass. |
| Mixed valid/invalid group | Two valid documents queued/saved; malformed quantity held with filename and stage. |
| Unmatched machine, ambiguous JC or operation/item | New automatic group regressions hold only affected documents; no enqueue. |
| Missing/malformed OCR identity, date, operation or low confidence | New automatic eligibility checks plus existing fixture/extraction tests pass. |
| Temporary API read failure | Mock 503 retries; attempts/retried reported. Queue retries at most three attempts. |
| Database insertion failure | One mocked queue insert fails; other documents still enqueue; failed ID/stage retained. |
| Duplicate submission | Partial-success group retry queues no saved rows; existing duplicate/shift regressions pass. |
| Large group | 45 documents prepared in 20/20/5 batches; all finish; queue concurrency tests verify three workers and per-operation serialization. |
| Interrupted jobs | Pre-write unchanged jobs resume; stale OCR checkpoints become retryable; durable uncertain intent is never resent. |
| Partially successful retry | Already saved documents are skipped; ambiguous documents remain visible; uncertain POST is called once. |

Four skipped tests require opt-in Mongo/timing configuration. Memory database tests do not establish real Mongo transaction/index durability. Paid OCR quality, live ERP persistence, real API rate-limit behavior, real browser-session recovery and production latency remain unverified.

## Measured performance and reliability

Run `node scripts/benchmark-bulk-queue.mjs` to reproduce the local mock benchmark. Artifact: `ocr-bulk-mock-benchmark-2026-10-12.json`. Sixty documents with a simulated 10 ms save completed in 262 ms through the queue versus 667 ms for a sequential reference (2.55×). Peak concurrency was three, all 60 saved, no jobs remained active, and duplicate resubmission queued zero documents.

Three-worker concurrency already existed; this benchmark verifies preserved throughput rather than proving a speedup over the prior production queue. The new automatic mixed-group test measures two shared machine/operation reads for three documents in one batch. Fresh per-document canonical validation and save-time pending/duplicate/readback checks intentionally remain. No production before/after timing is available.

## Remaining review and operational limits

Automatic processing requires complete extraction, OCR confidence ≥90%, readable job number/name and operation, an unambiguous card/item/machine, a valid source date and quantity. Missing business-critical data, contradictory names/parties, ambiguous item mappings, uncertain OCR/dates, excess quantities and new cautions require review. Existing Day default and validated machine aliases are reused; no required OCR facts are fabricated.

Start automation with the new group button. Existing manual group confirmation and individual controls remain available. Preparation continuations and save recovery use the authenticated browser/session. An independent always-on scheduler was not added; closing all clients can leave work awaiting a later authenticated resume. Queue leases are ten minutes, longer than the server execution budget. OCR remains globally serialized to protect checkpoint/claim behavior and provider limits. The new automation action applies to production PDF groups; plate and dispatch workflows are unchanged.
