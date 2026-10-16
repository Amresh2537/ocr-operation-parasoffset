# PDF workflow performance — 16 October 2026

## Observed live timings

Read-only inspection of the latest 200 production save attempts and 100 page-generation usage records. The statistics below describe historical observations, before attributing any benefit to this change. Successful save outcomes include `SAVED` and `ALREADY_SAVED` (66 samples). Completed page-generation records provide 91 OCR samples. These are server timings, not browser click-to-completion measurements.

| Stage | Median | 90th percentile | Maximum | Samples |
| --- | ---: | ---: | ---: | ---: |
| AI page generation | 21.20 s | 50.70 s | 69.70 s | 91 |
| Successful save, total | 2.85 s | 5.34 s | 14.83 s | 66 |
| Save validation | 0.37 s | 0.96 s | 12.48 s | 66 |
| Duplicate lookup | 0.23 s | 0.62 s | 3.79 s | 66 |
| ERP completion write | 0.32 s | 0.61 s | 1.02 s | 66 |
| ERP readback | 0.17 s | 0.44 s | 0.82 s | 66 |
| Database row load | 0.55 s | 0.62 s | 1.25 s | 66 |
| Machine catalogue during full validation | 0.009 s | 9.91 s | 12.47 s | 10 |

Parallel stages overlap. Their medians must not be added to calculate total latency. Machine-catalogue observations mix cache hits and upstream reads.

## Implemented improvements

1. **Job Card search:** keep four request slots continuously occupied, instead of waiting for every request in a batch before starting the next batch. Search terms, response ordering, complete-inventory fallback and ranking rules are preserved.
2. **Extraction preparation:** download verified Drive bytes and read extraction settings concurrently. Both finish before extraction begins. Separate timings now identify each read.
3. **Submission preparation:** start loading the row while resolving the saver's display name. The durable attempt audit still completes before validation and the ERP write.
4. **Settings reads:** remove an operation-alias database query whose result was discarded.
5. **Save locks:** claim an uncontended lock with one database insert. Expired-lock cleanup runs only after a unique-key collision. Competing workers, lease duration and owner-checked release remain covered by tests.

The ordinary lock acquisition uses one database operation instead of two. No absolute live time saving has been established for it yet.

## Controlled mapping benchmark

A local mock used 14 search terms, four concurrent requests, and a fixed mix of 80 ms and 10 ms responses. The previous batch scheduler took 325 ms; the rolling scheduler took 148 ms (54% less time in this specific mock). This is not a prediction of live ERP speed. Uniformly slow responses will show a smaller benefit.

Regression tests also verify that extraction settings and downloads start together, saver-name lookup does not delay row loading, and parallel lock contenders retain a single owner.

## Remaining bottlenecks and next steps

- **AI response time dominates extraction.** Code scheduling improvements do not eliminate the observed 21-second median generation time. Any faster model or rendering change needs comparison on the same representative PDFs, checking omitted rows, quantities and job numbers before adoption.
- **Cold machine-catalogue requests can dominate mapping.** A five-minute server cache already exists. Further reduction needs investigation of the upstream machines endpoint; its server implementation is outside this workspace.
- **Database round trips contribute materially to submission time.** The lock change removes one on the normal path. App/database network placement and latency are worth measuring next; a region mismatch has not been verified.
- **Submission already uses three workers for independent operations.** Rows sharing an operation remain serialized. Fresh pending/duplicate checks and post-write verification are still required.

## Verification

Full suite: 794 tests, 790 passed, 4 optional tests skipped, 0 failed. Lint passed for changed source and test files. The production Webpack build and `git diff --check` passed.

No live ERP submission or new provider extraction was performed to benchmark these changes. The live numbers above come from existing timing records. Live before/after improvement and browser end-to-end timing remain unverified.

## Mapping and By group loading follow-up

- Workspace authorization and independent metadata reads now overlap, rather than serializing initial loading.
- By group uses its own loader without the full mapping queue overlay.
- Selected group rows exclude historical ERP candidate inventories while retaining original source and approval evidence. The regression fixture removes a 940 KB candidate inventory.
- Read-only measurement of the full mapping workspace returned 900 rows / 8,851,055 JSON bytes in 24.24 seconds. Audit/history fields remain a substantial part of that payload. These changes do not establish a live before/after speed improvement for the full mapping page; reducing its initial payload safely remains follow-up work.

Completed groups now remain visible with explicit Pending and Completed counts. Completion details expose verified ERP completion IDs; queued and uncertain writes remain Pending. Saved rows remain excluded from submission actions.
