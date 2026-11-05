# By group deployed timeout follow-up — 5 November 2026

The user still saw “Production data could not be loaded” and the shared request deadline after deploying the preceding processing changes. Those changes did not eliminate the workspace-level history read.

## Findings

- `workspaceUrlForView` previously retained `/api/imports` for every tab after a full workspace read had started. Navigating from mapping/report into By group therefore inherited a full-history request even though groups have their own paginated data source.
- A direct By group visit used `entries=none`, which still read every entry with completion evidence, enriched historical saver names and awaited reconciliation writes. It was not a metadata-only operation.
- Status checking imported the Google SDK eagerly, constructed an OAuth client and could migrate legacy tokens. This work was unnecessary for a connection-status read.
- Read-only database observations found 66 PDF records, 3,663 entries and 55,864,216 bytes of entry BSON. File metadata read in 132 ms; the latest file contained 25 rows. A separate historical completion-projection transfer hit its 20-second network deadline. The size/metadata checks and transfer were separate connections, so this is not a hosted end-to-end benchmark.
- The public hosted page responded HTTP 200 in 1,363 ms. The unauthenticated imports API returned 401 in 56 ms. No login cookie was copied or fabricated; authenticated Vercel runtime timings were unavailable.

## Changes

By group always requests `/api/imports?entries=metadata`, including after warm navigation from a row-heavy tab. This mode loads the file list, connection/automation configuration, saved Drive sources and the small matching-rule settings. It never reads production entries or completion history, checks token-budget history, reconciles duplicates, or recovers stale extraction records. Matching rules remain available for manual review.

The client issues just this metadata request on initial By group startup, instead of also issuing a redundant queue summary. Existing loaded rows and verified totals remain in state. A fresh metadata read does not pretend the workspace is empty or display a guessed zero review count. The full mapping/report contracts and write guards remain intact. Ordinary `entries=none` summaries resolve stored completion evidence in memory rather than updating records during the summary request.

Google status now reads encrypted shared/legacy token state without constructing the Drive SDK or migrating tokens. The SDK is loaded lazily for actual OAuth/Drive use, where existing migration behavior remains. Metadata queries use bounded database deadlines and caller cancellation; authority checks still fail closed. Successful imports responses expose `X-Workspace-Loader: metadata-v2` and phase timings through `Server-Timing`. Slow successful workspace requests log numeric phase timings without source data or credentials. The duplicate yellow alert for a workspace-load failure was removed; the main error banner remains.

## Verification and deployment

Full regression run: 1,034 tests, 1,030 passed, zero failed, four skipped. Production build and targeted lint pass. Follow-up tests also verify exact legacy-token eligibility and preservation of matching settings. Regression tests reject entry/history reads and reconciliation writes from the metadata path, check navigation after a full read, verify a single startup request, and preserve previously loaded rows and totals.

This follow-up has not been committed, pushed or deployed by the assistant. Hosted authenticated verification remains pending. After deployment, the By group network request should use `entries=metadata` and its successful response should include `X-Workspace-Loader: metadata-v2`. Database/provider/network outages can still fail; no result is reported as successful merely to suppress an error.
