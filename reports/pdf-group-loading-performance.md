# PDF By group loading: November 5, 2026

The screenshot showed both a workspace request timeout and a group-list timeout, followed by an incorrect empty-state message. Read-only checks of the configured database found 66 PDF files (65 EXTRACTED, one PARTIAL) and 3,663 historical production entries. The projected group-list data was about 2.8 MB of JSON. File records totaled about 82 KB in BSON, so file metadata was not the large transfer in this measurement.

Observed timings from this workspace:

| Operation | Elapsed |
| --- | ---: |
| Initial MongoDB connection | 13,496 ms |
| Server-side aggregation measuring projected group rows | 60 ms |
| Single-cursor transfer of projected group rows | 28,855 ms |
| Existing bounded parallel reader, same projection and 3,663 rows | 7,268 ms |

These are direct database measurements, not authenticated end-to-end Vercel/browser timings. Separate runs and connection/network conditions can affect the comparison.

The group-list endpoint and metadata workspace response now use the existing six-batch reader instead of transferring all historical entries serially. All rows and completion reconciliation remain intact; failed reads still fail instead of returning partial data. Client group reads and initial workspace summaries allow 90 seconds for cold connections and transfer. POST deadlines are unchanged.

The group panel now distinguishes a failed list from a successful empty list, keeps existing groups available when a refresh fails, and offers a list retry. A regression test verifies failure, absence of the misleading empty state, and successful retry.

Validation: 67 relevant tests pass across group UI, completion reconciliation, group APIs, workspace transfer/refresh, and dashboard review selection. Targeted ESLint and diff whitespace checks pass. Live hosted performance after deployment remains unverified.

## Follow-up: remaining loading time

A further read-only check found 494 PENDING_REVIEW/MATCHED rows, 1,308 SAVED/ALREADY_SAVED rows and 1,861 excluded historical rows. All saved rows in that snapshot had explicit Day/Night shifts. The list reader now excludes rejected/cancelled/ignored/superseded sources and keeps saved completion evidence without historical OCR text when shift is explicit. Legacy saved records with missing or nonstandard shift retain full source evidence for duplicate verification. Row ordering and completion summaries are preserved.

The measured transfer fell from about 2.8 MB to 1.29 MB, reading 1,802 relevant rows. One run returned 337 pending groups in 6,454 ms, producing about 185 KB of group JSON. The selected default group's two detail rows read in 179 ms (6.5 KB database transfer). This does not establish end-to-end hosted load time.

Cold application reads also awaited all index-management commands in database(). Listing, permission/configuration reads and their dependencies now request the connection without waiting for index bootstrap. Write callers retain the default index gate, including the live-save unique index. A regression test holds index setup pending and verifies reads proceed while writes remain blocked until protection is ready.

Follow-up validation: 63 relevant tests pass across database bootstrap, group loading/completion, workspace transfer/UI/permissions, and AI provider paths. Targeted lint passes. Hosted cold-start/loading performance remains to be checked after deployment.

## Progressive loading: newest PDF first

The default list endpoint now returns only the newest PDF's complete groups. It supplies a validated keyset cursor; subsequent requests load three older PDFs at a time, followed by a final legacy/orphan-source page. New uploads above the cursor appear on refresh without shifting the remaining pages. Existing full-list behavior remains available with `all=1`.

The client publishes the first response immediately, loads the selected group's rows independently, and drains older pages sequentially in the background. It preserves selection, merges groups without duplicate keys, cancels obsolete queues on refresh/unmount, and retries a failed older page from its cursor without discarding usable groups. Save polling does not restart an active pagination queue. A successful empty state is shown only after the queue completes.

Completion verification remains scoped by JC/operation across all PDFs, including legacy operationId-only records. Each PDF is loaded completely, so a group cannot have a partial item count because of pagination.

A write-blocked benchmark against the configured database returned the newest PDF's 21 groups in 493 ms, with an 11,024-byte page. Connection setup took 465 ms separately. This measures the page loader, not browser/Vercel end-to-end latency.

Validation: 59 relevant tests pass, including complete pagination coverage, orphan records, cross-file duplicate detection, new uploads during paging, usable selected rows while a later page stalls, retry from the failed cursor, and rejection of obsolete responses after refresh. Targeted lint passes. Deployment and hosted verification remain pending.

## Local first-load investigation and connection-pool isolation

The user reported about 15 seconds on the first local opening. The local server was reachable on localhost/IPv6, while 127.0.0.1 refused connections. Authenticated browser reloads were observed through the development log; no session cookie or credential was copied or fabricated.

Development logs showed MongoWaitQueueTimeoutError during concurrent startup reads. The previous shared ten-connection pool allowed heavy background history/index work to block interactive queries for the ten-second checkout deadline. Interactive group, permission and small configuration reads now reuse a separate pool capped at six connections. Background work retains its ten-connection pool, and write/index protection remains unchanged. Queue-only metadata reads use the interactive connection; full workspace history stays on the background pool.

The sidebar now preloads the latest group list on hover/focus/click, followed by its selected rows. A short-lived, single-use in-memory cache shares those reads with the mounted group panel. Manual refresh invalidates warm data; failed/expired reads are not reused. No data is persisted in browser storage. Server-Timing headers and development-only phase logs expose authentication, connection/bootstrap and query time without logging source data or credentials.

After the user confirmed a local reload, actual development logs showed first-list total 230 ms and selected-row total 177 ms. Another reload showed first-list 217 ms and selected-row total 2,066 ms. Older page reads continued separately. No new pool-checkout error appeared in the observed reload window. These are actual request-handler timings; complete cold browser/navigation timing is not established by these logs.

Validation: 66 targeted tests pass, including independent interactive/background clients, index gating for writes, one-use prefetch adoption, invalidation, expiry, and duplicate-read prevention in the real group component harness.
