# Dispatch loading verification — 6 November 2026

The local GET handler code was exercised against the configured MongoDB database
through read-only diagnostic I/O. Authentication was substituted inside the
diagnostic process only. No HTTP sessions, ERP writes, source changes, index
creation, cleanup or extraction were performed.

Before: the shared default status handler failed at the 25-second diagnostic
deadline. It unnecessarily downloaded source documents, large line snapshots
and detailed audit history for screens that already have dedicated data routes.

After: default status reads only connection settings and the latest run.
Run history requests 25 projected runs; entry log requests 25 audit records per
page with server-side search. Independently loaded screens remain visible if
connection status fails. Superseded requests are cancelled and ignored.

The broader check also reproduced a separate Sequential Gaps error: MongoDB
code 292, sorting exceeded its 32 MiB memory limit. Gap retrieval now scans the
built-in `_id` index; voucher-number ordering remains in the existing gap
calculation. The existing 20,000-document cap and truncation indicator remain.

Final read-only measurements (not browser end-to-end timings):

| Request | Status | Duration |
| --- | --- | --- |
| Connection summary | 200 | 306 ms |
| Legacy default status | 200 | 75 ms |
| Run history | 200 | 143 ms |
| Entry log pages 1 / 2 | 200 | 1,788 / 1,603 ms |
| Review register | 200 | 974 ms |
| Progress | 200 | 77 ms |
| Daily report for 6 November | 200 | 48 ms (no source rows dated that day) |
| Financial-year gaps | 200 | 3,203 ms (1,001 documents) |
| Fetch history | 200 | 177 ms |

See `before.json` and `after.json` for query timings and payload sizes. The
logged-in browser was unavailable for visual verification. Production HTTP
smoke checks verify login boundaries and all Dispatch route redirects.
