# Remaining dispatch requirements: verification result

**Later update:** New ERP posting was subsequently verified: challan 11676,
GREEN LAM quantity 6,000, transaction 3316. See
`dispatch-application-posting-fixed-2026-11-11.md`. The table below preserves the
earlier verification state.

Checked 11 November 2026, approximately 21:57 IST. This is local application
verification against the configured database and ERP integration. No hosted
deployment or installed Windows bridge changes were performed.

| Requirement | Verified result | Remaining dependency |
| --- | --- | --- |
| Successful new automatic ERP posting | The resident worker continues automatically: 328/863 vouchers processed at 21:56 IST. One existing transaction was reconciled in this run. New POSTED rows and automatic POSTED audit events are both zero. No READY_TO_POST rows were present in the active April-onward data at this check. | A genuinely clean new voucher or corrected source/ERP data is needed before a new write and its ERP readback can be verified. Existing transactions cannot be counted as new posts. |
| Slow dashboard status | Fixed and measured locally. Frequent polling previously fetched the complete 863-voucher queue. The raw read returned 503,980 bytes in 5,818 ms; its projected equivalent returned 649 bytes in 154 ms. The real GET handler then completed in 766, 433 and 307 ms with the configured database. Actual authenticated local HTTP requests completed in 437, 425, 314 and 307 ms, compared with earlier 6–8 second requests. | These measurements establish the status improvement, not complete Tally export/ERP processing speed. |
| End-to-end Tally fetching speed | Recent stored server receipt batches completed in about 200–218 ms; those timestamps measure ingestion only. The latest saved bridge contact at 17:06 IST reported Tally ECONNREFUSED. | Live Tally/export timing requires the Windows PC and company to be reachable. The user confirmed that PC is currently inaccessible. |
| Current and historical collection together | Local integration test passed: it pauses a historical connection and proves current fetching completes concurrently; it also pauses ERP maintenance and proves another current fetch still completes. Independent hosted processing queues also passed their regression test. | No overlap was observed in the latest 100 saved source sync runs. Installed-bridge simultaneous collection cannot be certified without the Windows PC. |

The status optimization computes queue length and next document type inside
MongoDB, while preserving progress, counters, next type and stop availability.
Posting rules and authorizations were not relaxed.

## Validation and evidence

- Full suite: 1,230 tests, 1,226 passed, four skipped, zero failed.
- The 30 targeted posting/authorization/concurrency tests passed with local
  fixture sockets. An initial sandboxed concurrency attempt failed on EPERM
  binding localhost; its permitted rerun passed.
- ESLint, production webpack build and `git diff --check` passed.
- `dispatch-pending-verification-2026-11-11.json`: bridge contact, source syncs,
  read timings and lack of observed source overlap.
- `dispatch-status-speed-fix-2026-11-11.json`: actual GET handler results using
  real Mongo reads with diagnostic authorization stubs, without scheduling work.
- `dispatch-automatic-posting-confirmation-2026-11-11.json`: live worker and
  posting counts. The final verification is read-only.

Live new-posting success and installed-bridge parallel collection remain
unverified for these concrete reasons; passing local tests is not substituted
for that live evidence. No synthetic production vouchers or guessed quantity
overrides were used.
