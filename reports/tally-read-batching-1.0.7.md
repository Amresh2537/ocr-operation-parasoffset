# Tally bridge 1.0.7 - bounded detail reads and observable sync

The reported symptom was a 300-second Tally timeout while the previous bridge requested full details for the entire changed/history collection. The customer has not supplied the underlying Tally process diagnostics. The timeout establishes that a response did not complete; it does not establish whether Tally was busy, blocked, disconnected or overloaded.

## Resulting read flow

1. Company test uses a separate deadline of at most 30 seconds.
2. A lightweight voucher index requests GUID, MasterID, ALTERID, date, type and number only. It is streamed to temporary disk and read sequentially; full inventory/ledger methods are excluded.
3. The bridge requests full details for at most 20 selected vouchers, using a MasterID filter or a validated GUID fallback. Detail responses are verified against the index before parsing/upload: all requested IDs must be present once and have unchanged identity/version/date/type/number. There is no fallback to a full-detail company export.
4. Completed groups upload before the next detail group is requested. Read-only connection/timeout failures split a group into smaller serial requests, down to one voucher. Unexpected, duplicate, missing or changed data fails explicitly.
5. Upload batches keep the 20-voucher/100-line bounds and add a 3 MiB document-data budget; an individual voucher is never split or truncated. An oversized voucher fails explicitly. Detail-response buffering is capped at 8 Mi characters, with smaller reads attempted for oversized groups.
6. Final watermarks advance only after the complete export and all uploads are acknowledged. Partial receipt/retry behavior is unchanged. No automatic retry of ERP writes was added.

The TDL collection Type/Fetch/Filter approach follows [Tally's collection documentation](https://help.tallysolutions.com/objects-and-collections/). The request contracts and parsing are tested against simulated responses, not the customer's live Tally installation.

## Progress and error reporting

The local `/api/status` endpoint reports the version, stage, start/finish timestamps, elapsed time, downloaded bytes, fetched count and upload acknowledgements. It returns no token/configuration secrets. The control panel polls every 1.5 seconds and displays connection-test, index, numbered detail-batch, retry, upload and matching stages. A disconnected status poll is shown as unknown progress, not successful completion. A restarted run clears the previous finish time.

Timeouts and connection errors identify the failed stage. Config/token storage is unchanged; preserve the existing bridge-data directory when replacing program files.

## Validation

- 145 dispatch/Tally tests passed, excluding the previously documented unrelated dispatch-source-keys.test.mjs file.
- New cases verify 20/20/1 actual Tally detail requests, upload-before-next-read ordering, smaller read retries, complete response validation, stalled response cancellation, stage-specific deadlines, byte-bounded batches and explicit single-voucher size rejection.
- The local bridge HTTP test verifies responsive live status during a stalled company request, 409 for concurrent sync, terminal success/failure state, final watermark behavior, and unchanged saved token/bridge ID.
- Control-panel tests verify version, elapsed time, counts, byte progress and visible failure/disconnection states.
- The actual generated release/paras-tally-bridge/server.mjs passed the standalone HTTP integration test with isolated temporary settings and a simulated Tally/application server.
- ESLint and git diff --check passed.

## Delivery and remaining verification

Use release/paras-tally-bridge-1.0.7.zip; the unzipped program folder is release/paras-tally-bridge. Stop the old bridge, replace all program files while retaining bridge-data, start once, and confirm Bridge 1.0.7 in the page before running full report-only reconciliation. Earlier invoice-capture and field-recovery behavior is retained.

No hosted deployment, customer settings change, token rotation, live Tally read or live ERP write was performed. The customer's Tally process is not accessible from this workspace. Its actual acceptance/performance of the filtered detail requests still needs the first report-only run. A blocked Tally can still time out, including at the lightweight index; the new progress/error stage identifies which request failed.
