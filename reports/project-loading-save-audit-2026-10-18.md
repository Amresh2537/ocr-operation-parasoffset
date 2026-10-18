Audit checked on 18 October 2026. Production reads only: no ERP submissions, OCR, queue recovery, index creation, or production database changes were performed. Timing observations came from direct database reads and ERP GETs from this workstation; they do not measure the deployed application's browser experience.

| Check | Result |
| --- | --- |
| Full regression suite after changes | 813 tests: 809 passed, 0 failed, 4 optional integrations skipped |
| Slow ERP simulation | 3 scenarios passed: verified save, timeout, missing readback |
| Production build / lint | Passed |
| Built HTTP authentication/security smoke | Passed |
| Active production save jobs at observation | None |

The latest 200 recorded successful save attempts, dated 16–17 October, had a 2.762-second median, 3.579-second 90th percentile and 14.825-second maximum server duration. ERP write median was 312 ms; readback median was 167 ms. These figures exclude browser interaction/queue wait and do not validate new live writes. Direct operation GET observations were 3.521 seconds initially and 813 ms on repeat; later reads were 1.128 seconds and 821 ms.

Loading remains the main limitation. Both direct workspace reads returned the same 1,046 entries and 559 pending rows. Before the change, the full read transferred 13,505,647 JSON bytes and took 39.372 seconds. With the listing projection it transferred 10,668,170 bytes and took 24.706 seconds. Payload decreased by 21%; the timing difference includes network/cache variability and is not a controlled estimate of production improvement. Lightweight group reads still took 8.0–9.5 seconds and summary reads 7.2–9.3 seconds in these observations.

Two changes were made:

- Workspace listings omit server-only save prevalidation, ERP payload copies, and repeated historical resolution snapshots/confirmed values. Stored records are unchanged. History text, reviewer, date, remarks, current issue resolutions, original source, and source approval evidence remain available. Review/save endpoints continue reading full validation evidence. Tests verify matching snapshots and displayed history are preserved.
- Save-status polling queries saved evidence only for relevant unresolved JC/operation pairs; empty queues skip that history query. Verified completion reconciliation and uncertain-write protection remain covered. A duplicate field in the snapshot serializer was also removed.

No failing defect was found in the exercised save, duplicate, ignore, completion, queue recovery or source-review flows. Passing tests do not establish that the project has no bugs. The four opt-in integrations were not enabled, and no new live ERP write, browser end-to-end save, or deployment restart was exercised.

Further loading work should use paginated/lazy history and report data, while preserving source evidence and current approvals. The full workspace remains large and should not be described as fast. Changes from this session are local; deployed timings after release remain unverified.

Machine-readable observations: `loading-save-audit-2026-10-18.json`, `loading-save-audit-optimized-2026-10-18.json`, and `loading-save-fields-2026-10-18.json`. The reusable read-only script is `scripts/audit-loading-save-speed.mjs`.
