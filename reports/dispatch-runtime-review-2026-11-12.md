# Dispatch runtime review — 12 November 2026

## Live findings

The read-only live status check at 14:26 IST matched the screenshot: 1 POSTED, 348 ALREADY_RECORDED, 1,976 REVIEW_REQUIRED and 51 SOURCE_CHANGED_AFTER_POST item lines. These are item counts, not voucher counts. The only newly posted line was delivery voucher POPL/353/26-27, quantity 6,000, ERP transaction 3316. A subsequent fresh ERP GET found transaction 3316 in the ledger.

The historical automatic run had checked 627 vouchers and retained cumulative totals of 0 newly posted, 5 already recorded, 1,328 held lines and 105 errors. Its totals cover that run, whereas the progress cards cover all imported lines. The separate earlier posting-repair run accounts for the one new posted line.

Leading current hold flags (counts overlap):

| Flag | Lines |
| --- | ---: |
| No unique ERP dispatch-order match | 1,689 |
| Duplicate evidence cannot safely identify the source line | 395 |
| Missing challan | 239 |
| Material challan/date mismatch | 209 |
| Linked DN not yet verified locally | 123 |
| Quantity exceeds order total | 59 |
| Invoice/DN quantity mismatch | 58 |
| Source changed after earlier write | 51 |

The current-day cards for 12 November are independent of these historical totals. Zero current-day results do not mean the historical posting count was lost.

## Independent matching audit

`dispatch-matching-readonly-2026-11-12.json` records a later snapshot: 2,428 source lines, 1,880 fresh ERP orders and 3,253 fresh ERP transactions. Source rows increased during this investigation, so the screenshot was not a final import total.

A pure-rule scan of open rows identified 46 possible new matches and 213 possible existing-record matches. It does not perform the full FMS/serial, local-conflict, linked-DN and coarse-duplicate workflow, and cannot authorize any posting. For example, several possible matches contain multiple challans and are correctly subject to further allocation checks. A missing unique match must not be interpreted as proof that the ERP order itself is absent.

## Local fixes

- Expected linked-DN identity, allocation and dependency holds now increment held totals without incrementing technical-error totals. Real technical exceptions still increment errors. Existing historical counters were not rewritten.
- Verified ready delivery items may proceed through the existing writer while unmatched sibling items remain held. Linked invoice allocations remain indivisible. Source-change holds, prior attempts, write leases and fresh duplicate/readback checks remain enforced by the writer.
- Test-module imports now isolate mocked services between invocations. The added end-to-end regression exposed cached test services crossing scenario boundaries; the helper now avoids that contamination.

No live database row or ERP transaction was changed by this investigation. These code changes require deployment before they affect the hosted application. Genuine matching and source-data holds still require reconciliation; this review is not a claim that all data is downloaded or all held entries are ready to post.

Validation: full suite 1,263 passed, 4 skipped, 0 failed; changed-file lint passed.
