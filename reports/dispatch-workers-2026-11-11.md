# Dispatch workers — 11 November 2026

Implemented only for Dispatch Reconciliation and its Tally bridge. Existing PDF and Plate flows were not changed.

## Result

- Business scope starts on 1 April 2026. Voucher dates control document ordering; ALTERID is a change checkpoint.
- Current-source and historical-source workers have separate locks. ERP processing has separate workers too. A slow historical connection or ERP request cannot hold the current-source lock.
- New installations bootstrap current documents first. Backfill imports April history in chunks of at most 200 vouchers, retaining a document-order cursor after complete acknowledgement. A generation fence makes history rescan safely when live initialization overlaps an earlier historical read.
- Config writes are serialized, merged against current durable state and atomically renamed. Historical completion cannot overwrite the live watermark. Server watermark changes use MongoDB $max and only LIVE batches can advance it.
- New bridge uploads acknowledge durable source before ERP matching. Processing continues independently between source syncs.
- Live clean records post automatically when enabled. BACKFILL records with reportOnly=false use a scoped automatic queue with the existing strict document identity, voucher lock, duplicate prevention, durable write intent and readback verification. No manual clean-record push is needed. Fresh report-only reconciliations remain read-only; reconciliation preserves existing authorized live/backfill processing ownership.
- Explicit report-only settings and DISPATCH_WRITE_ENABLED remain respected. Enabling writes in the bridge resets the historical cursor so existing report-only history can be received under automatic backfill ownership.
- Automatic queue workers recover interrupted steps after ten minutes. Uncertain writes must be verified and cannot be blindly resent. Recently held rows have a five-minute evaluation cooldown.
- Independent ERP lookups execute concurrently. Identical overlapping GETs share only their pending request; later calls always read fresh responses. Multi-item verification fetches each challan once per verification pass.
- Dashboard commands are deduplicated within their lane. Both the local panel and hosted connection controls expose April backfill.

## Measured external baseline (read-only)

See dispatch-speed-2026-11-11.json. This used the connection in .env.local; no application records, queue steps or ERP writes were performed.

- 1,060 source documents and 2,252 active item lines from April onward.
- Source documents occupy 122.73 MB uncompressed / 34.79 MB allocated disk space. Retained XML evidence contributes to source storage; this is larger than a few MB.
- The 50-row document-date register query examined 50 keys and 50 documents: 1 ms server execution, 163 ms observed call time.
- Mongo connection establishment: 2,357 ms on this machine.
- ERP orders probe: 1,400 ms; ERP transactions probe: 1,015 ms. Both returned HTTP 200. Each requested one row.

These observations support reducing serial integration calls and removing processing from the fetch path. They do not measure installed Tally export latency or establish deployed end-to-end posting throughput.

## Validation

Full suite before the final reconciliation-ownership regression: 1,137 tests, 1,133 passed, four skipped, zero failures. The final ingestion suite including that regression passed all 22 tests. ESLint and the production webpack build passed. The standalone bridge package was rebuilt.

The HTTP integration test deliberately pauses a historical connection and an ERP maintenance response, then proves current sync can still finish. It checks live checkpoint preservation, same-lane exclusion, independent source acknowledgements, and bootstrap cursor recovery. Additional tests cover bounded/resumable history, deferred live ingestion, automatic clean posting, scope isolation, explicit report-only exclusion, stale-worker recovery, and fresh post-write reads.

## Installation

The hosted application has not been deployed by this work and the installed Windows bridge has not been replaced. Deploy the hosted application first, then stop the existing bridge, copy the rebuilt release/paras-tally-bridge program files, retain its bridge-data directory and restart it. Version: 1.0.11.

For automatic operation, enable Automatic sync. Set DISPATCH_WRITE_ENABLED=true in the hosted environment and turn off Report-only cutover in the bridge to enable clean automatic entries. Existing saved source polling intervals are preserved; the new installation default is one minute. Keep the Windows user signed in and Tally/company open.
