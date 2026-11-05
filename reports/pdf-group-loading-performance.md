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
