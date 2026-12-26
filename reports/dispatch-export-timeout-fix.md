# Dispatch export timeout investigation

The reported message maps MongoDB connection/socket/pool errors to HTTP 503.
A read-only check using the configured database connected successfully in
565 ms. This establishes connectivity from the development environment; it
does not establish the deployed host's network status or identify its original
error without deployment logs.

The new PDF/CSV export had a reproducible expensive query. The per-item document
quantity lookup inherited the register's English numeric-sort collation. The
existing company/GUID index uses simple collation, so it could not serve the
string identity lookup. Execution statistics for two exported items examined
19,198 sibling records, against a 9,599-record collection. Exporting thousands
of items repeated that work thousands of times, including before rejecting
an over-limit selection. The route allowed 30 seconds of server execution
while its shared interactive pool had a 15-second socket timeout.

The correction reads register rows with their existing filters/sort, checks the
format limit immediately, then groups full document quantities once per unique
company/GUID in batches of up to 500. The totals query explicitly uses simple
collation and the existing company/GUID index. It preserves saved corrections,
decimal totals, separate units, missing-quantity and source-version checks,
and inclusion of physical siblings outside the register's row/status filters.
No indexes or business records were changed during verification.

Both export endpoints now use 8-second query execution budgets within the
15-second socket timeout and a separate single-query export queue. The three
interactive read slots remain available. Query execution timeouts return a
readable 504 rather than an incomplete attachment. Export authorization checks
are inside the error boundary so a database error there produces the standard
structured response. There is no retry of ERP writes.

After the correction, a read-only run exported all 5,694 matching pending rows
to an in-memory CSV in 3,923 ms, including connection/listing, six quantity
batches and CSV encoding. Quantity-query execution statistics for two distinct
documents examined 17 records using
`companyKey_1_voucherGuid_1_lineIdentity_1`. Counts can change as the live
register updates. No source row contents or credentials were logged, and the
CSV was not persisted. These are development-host measurements, not a deployed
latency guarantee. The default PDF limit remains 5,000; larger selections
should return the selection-limit message quickly or be downloaded as CSV.
