# Project review — 6 November 2026

Reviewed PDF import/extraction and retention, Drive discovery/downloads, ERP save
and duplicate checks, persistent save queues, Dispatch ingest/posting/receipts,
plate import/automation/save flows, and login/workspace access boundaries.
This is a code review and automated verification, not a claim that every
production scenario is bug-free.

## Corrected findings

1. **Drive scans silently stopped at 500 files.** Older files in a larger folder
   could never enter either PDF or plate processing. Folder listing now follows
   all returned page tokens. Later-page errors fail the scan explicitly and a
   repeated-token guard prevents loops. Tests cover 613 files, both source
   types, later-page failures, and repeated tokens.
2. **Repeated Dispatch batches returned unusable acknowledgements.** A completed
   batch retry returned a status without the voucher/item counts required by
   the bridge. It could also be rejected after a newer batch moved the live
   watermark forward. Completed batches now return their durable counts without
   replaying ingest or ERP work. Incomplete/failed batches return a conflict,
   never a successful acknowledgement. New receipts retain a source-batch hash
   to reject conflicting reuse of a sync ID. Failure handling now requires an
   owned, still-receiving batch, so a receipt lookup failure or subsequent ERP
   evaluation failure cannot overwrite successfully stored source history.
3. **Save-queue polling missed legacy completion evidence.** History lookup only
   checked `selectedOperationId` although duplicate identity also supports the
   older `operationId`. Queue polling now recognizes that fallback only where
   no selected operation exists, while rejecting an explicitly different
   selected operation. Regression tests verify both cases.

## Verification

- Full Node test suite: **1,112 passed, 0 failed, 4 skipped** (1,116 total).
- Repository-wide ESLint: passed.
- Production webpack build: passed.
- Built-server HTTP smoke: passed, including absent/forged-session rejection,
  Dispatch route redirects, security headers, and cross-site OTP blocking.
- Diff whitespace checks: passed.
- No live ERP POST, extraction, cleanup, source correction, or database write
  was performed as part of this review. Regression tests substitute those I/O
  boundaries.

## Remaining observations

- The earlier read-only speed audit found full PDF history slow: about 216 s
  for 3,759 entries / 40.6 MB. Paginated PDF group pages were about 0.55–0.71 s.
  That full-history path still needs a separate pagination/payload change;
  this review does not claim it was optimized.
- Earlier 200 successful PDF save attempts had a median of 2.56 s and p90 of
  3.42 s. These are historical observations, not a new live-save benchmark.
- Local installed Next.js is **16.3.5**, whereas the manifest and lockfile specify
  **16.4.3**. The above build/tests used the installed version. A clean install
  of the locked version still needs validation before deployment; dependencies
  were not reinstalled or downgraded during this review.
- Live Tally completeness from 1 February, hosted configuration, and logged-in
  browser behavior are not established by these local automated checks.
