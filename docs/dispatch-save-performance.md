# Final Save latency

The final Save performs a fresh quantity summary, source/rule checks, allocation
locking, the ERP write and readback verification. JC, S.No and quantity already
being visible does not prove that ERP capacity or document ownership is still
unchanged. These guards remain necessary.

Code review identified three avoidable waits:

- The manual and standard single-item save paths called `deliveryContext` to
  detect an existing delivery and then called a posting service that repeated
  that same detection. They now call the posting service directly. The service
  still rebuilds the context under the allocation lock. The integration fixture
  reads job/invoice/challan history six times rather than nine during submission.
- Direct manual saves verified the written transaction and then fetched its item
  balance. Both independent reads now start after the write settles and run
  together. Both must finish successfully before reporting a verified save.
  If a valid balance response lags the confirmed transaction, one fresh balance
  read follows transaction verification. A persistently wrong balance or a read
  failure remains unverified. Failed or timed-out balance requests are not
  automatically retried, and no ERP write is replayed.
  Rejected writes are not read back or replayed through this optimization.
- The browser kept the save action busy while reloading dashboard history and
  counts after ERP success. It now updates the completed row, allows the next
  item and refreshes the dashboard separately. Uncertain and failed saves retain
  their existing verification and error flows.
  Both the recent snapshot and the paginated register update immediately. The
  next selected item remains available while the server page refreshes.

The mutation response includes `Server-Timing` durations in milliseconds for
`session`, `db_setup`, `billing`, `preflight`, `submit` and `total` as applicable.
The timings contain no source document or credential values. In browser network
tools, inspect the final `POST /api/dispatch/lines/{id}` response header to
distinguish cold database setup from ERP-dependent work. A later dashboard
refresh is a separate request and no longer blocks a verified save.

Potential remaining costs require live timing evidence: cold database connection
and index setup, large paginated ERP job histories, client-wide item balance
responses and upstream ERP response times. The application currently obtains
the selected item balance from `/api/dispatch/all-items?clientName=...` (or the
legacy pending endpoint), then validates the exact item locally. The external
ERP implementation is outside this repository. No unsupported query filters or
stale balance caches were introduced to accelerate that endpoint.

The regression tests cover overlapping readback, readback failure followed by
verification without resend, fewer delivery probes, changed summary evidence,
capacity enforcement, concurrent vouchers and invoice/DN physical quantity.
They also cover delayed balance aggregates, persistent balance mismatches,
timeouts before and after an ERP commit, explicit rejections and locks held
until all parallel verification work settles.
No live save was performed to benchmark elapsed time or deploy this change.
