# Tally bridge versus Apps Script: source audit and local correction

## Decision

Keep the currently working exporter → Apps Script → Sheets route for now. The updated direct bridge is the preferred long-term ingestion route **after live field comparison and identity reconciliation**. Restarting the existing bridge alone cannot be certified to reproduce the Sheet export or safely replace existing imported records.

Both approaches read Tally XML from a local Windows process. Apps Script does not independently reach a Tally instance on the office PC. The important differences are requested XML collections, mapping, retry/checkpoint behavior, and where source evidence is retained. The [official Tally collection reference](https://help.tallysolutions.com/collection-definition-attributes/) documents Fetch/Native Method selection; [Tally's nested-fetch guidance](https://help.tallysolutions.com/how-to-choose-the-right-approach-from-tdl/) covers nested subcollections.

## Evidence and limits

- Supplied source: `/Users/amreshkumar/Downloads/Copy of Tally Reco (1).xlsx`; SHA-256 `5d6aec956b55381627c96030235fba0bb12624900e828ec0824844cba8b94f68`.
- All 1,980 voucher rows and 4,273 item rows were read without changing the workbook. Period: 1 April–17 November 2026; 1,280 GST SALE and 700 Delivery Challan vouchers. No duplicate voucher keys, duplicate item keys or orphan items were found.
- Supplied pasted Apps Script is batch protocol 2. The repository's `tally-google-sheets/Code.gs` and exporter use protocol 1. These are different versions; using that local exporter with the pasted endpoint will fail its protocol check. The actual installed exporter version was not observed.
- The pasted file was treated as source code for review. Its opening setup/deployment instructions were not treated as instructions from the user to deploy or run it.
- Historical 18 November database snapshot: 284 documents, comprising 282 Excel imports and 2 detailed-JSON imports. Bridge IDs were `excel-import` and `detailed-json-import`; no document contained bridge Tally XML. Its missing fields cannot be attributed to a successful bridge sync.
- The earlier October reconciliation report records 2,040 filled cells and 244 added invoices from an earlier workbook. It demonstrates gaps in those prior imported records, not the installed bridge's live output. It is not a comparison against this larger workbook.
- A Drive metadata read of a raw XML file linked in this workbook returned 404 under the connected account. No original customer XML was available through that link. No live Tally connection, current production database read, hosted deployment, restart, ERP post, or production data change was performed for this audit.

Machine-readable evidence: `output/tally-bridge-audit-20261120/workbook-audit.json`.

## Concrete gaps

| Area | Bridge before this change (repository 1.0.11) | Supplied Apps Script / exporter | Local 1.0.12 change |
| --- | --- | --- | --- |
| Core identity, dates, quantities, description, rate, amount | Already mapped; full descriptions and several invoice fields had previous fixes | Mapped | Retained |
| Nested Tally fetch | General inventory/ledger wildcards, without the exporter's explicit child paths | Local exporter explicitly requests descriptions, batches, orders, accounting/GST lists, addresses and transporter data | Adds those explicit child paths; existing paging/filtering retained |
| Buyer, consignee, GSTIN, PO/payment/transport/e-invoice fields | Most already in `source.invoice` | Vouchers columns | Retained; LR number/date added |
| Ledger party flag and bill allocations | Ledger name, amount, tax rate only structured | Party flag mapped; bill detail only in raw source | Party flag and bill allocations structured; party amounts preserved as an array |
| Discount and rate unit | Raw item XML only | Items columns | Added to `source.details` |
| Batch and order allocations | Raw item XML only; selected order numbers extracted | Separate Batches/Orders tables in code | Added per-item `source.details.batches` and `.orders` |
| Tracking and multiple item references | One main JOB/S.No/LOT in dispatch projection; raw XML retained | Reference strings, often multiple values | Arrays preserve all matched line-description references; raw order and tracking values retained |
| GST evidence | Unique numeric rate strings | Values and valuation labels concatenated | Retains valuation evidence in addition to existing numeric rates |
| Unknown UDFs / inventory entries without an item name | Header plus named item XML retained; nameless inventory entries dropped from projection | Raw XML reference | Exact returned voucher retained under `source.originalVoucher`, with SHA-256; raw/mapped inventory counts exposed |
| Stored source refresh | Header mapping refreshed on server; newly parsed item details were not assigned back | Apps Script replaces keyed table rows | Server now also refreshes available structured item details from source XML |

The database representation is nested JSON, rather than five tables with identical column names. This provides richer source evidence; it is not a claim of byte-for-byte equality with every Sheet cell, nor that every Tally field has a dedicated database column. The preserved XML contains fields outside the dispatch projection.

## Problems that a restart does not solve

1. **Voucher types:** defaults are Sales / Delivery Note, while this workbook uses GST SALE / Delivery Challan. Saved installation settings were not inspected. Choose the exact real types; perform a bounded reconciliation rather than assuming previous checkpoints will reread skipped history.
2. **Legacy identities:** historical imports use synthetic `excel:...` voucher GUIDs. Existing workbook reconciliation retains those IDs on matched documents; new workbook imports use real GUIDs but `tally-item-N` line IDs. The bridge uses real GUIDs and derived/Tally line identities. A naive switch can create duplicate vouchers or replace item identities and detach posting history. The updated hosted ingestion route rejects known file-import identity conflicts with HTTP 409, code `IMPORT_IDENTITY_RECONCILIATION_REQUIRED`, before batch writes. Migration itself has not been run or implemented here. This guard is not a universal identity resolver for every possible third-party import format.
3. **Party versus buyer:** 796 voucher rows have a Buyer different from Party. They are distinct business fields and should not overwrite each other. ERP client matching requires an explicit business rule.
4. **Reference semantics:** DispatchDocNo is a transport/document reference; it does not automatically prove an ERP challan or linked Delivery Note. A JOB label stored as PONumber is not automatically a genuine purchase order. Multiple JOB/S.No values need allocation before posting; the existing single-value dispatch projection still uses its existing selection behavior. New arrays preserve evidence rather than solving that allocation.
5. **Deleted vouchers:** incremental ALTERID alone is insufficient evidence of deletion. Use a complete, scoped source reconciliation to establish absence; neither a partial workbook nor an incomplete sync justifies removing records.
6. **Historical failures:** reports for 1.0.8/1.0.9 document connection timeouts, a CMPINFO counter mistakenly parsed as a voucher, and a separate hosted HTTP 401. Existing fixes address those defects; no evidence establishes which installed release currently runs or proves a present-day speed advantage.

## The workbook is not a complete control for every field

- Present tabs: Vouchers, Items, _SyncState. Ledgers, Batches and Orders are absent, although the pasted script creates them. Their row-level completeness cannot be checked from this workbook.
- PODate, DeliveryNoteDate, LRNumber, LRDate and EWayBill are blank in all 1,980 vouchers; RateUnit is blank in all 4,273 item rows. An empty cell alone cannot distinguish missing Tally data from a missing fetch or mapping alias.
- 43 item rows have no item name. The updated bridge preserves their source XML and exposes the raw-versus-mapped count; they remain outside the normal named-item dispatch projection.
- OrderNumbers and TrackingNumbers are populated in 4,230 rows each, but only 43 and 77 respectively contain non-placeholder values. `Not Applicable` is not evidence of a real order or tracking link.
- 1,937 PartyAmount cells contain multiple newline-separated amounts. Do not add those strings together blindly: the parser reads both ledger-list variants, so equivalent duplicate representations need inspection in the original XML.
- The pasted BuyerAddress mapping collects BASICBUYERADDRESS **and** generic ADDRESS anywhere below the voucher. That can combine separate address contexts. The bridge's dedicated buyer/consignee arrays intentionally need not equal this flattened cell.

## Automation choice

| Route | Assessment |
| --- | --- |
| Current exporter → Apps Script → Sheets → database importer | Practical interim route because its export has worked for the user. Automating ingestion requires an authenticated Sheets reader or a dedicated push endpoint, durable import state, retries, source-version checks and legacy-ID matching. A deployed Apps Script URL alone does not provide this: the supplied `doGet` returns health/protocol only. |
| Updated bridge → authenticated application ingestion → database | Preferred eventual primary route: fewer intermediate writes, existing incremental checkpoints, bounded detail pages/uploads, retries, source retention and direct acknowledgements. Completeness and speed still require a live comparison. |
| Bridge primary plus Sheet export for periodic comparison | Useful after successful cutover. Compare stable company/voucher identities, ALTERID, item counts, quantities, amounts and selected fields; do not use two independent primary writers. |

Apps Script adds service/runtime constraints: Google currently documents a [6-minute execution limit and account-specific quotas](https://developers.google.com/apps-script/guides/services/quotas). The supplied batching and DEFERRED response logic help only if the matching exporter actually retries leftovers. Interactive chat reads are not a background automation service; unattended updates require a scheduled worker or push integration with credentials.

## Local demonstration and validation

`node scripts/demo-tally-bridge-parity.mjs` writes `output/tally-bridge-audit-20261120/structured-demo.json`. It uses a clearly constructed fixture, makes no Tally/database calls, and demonstrates nested source JSON plus a verified compression/storage round trip. The fixture has separate buyer/consignee, two JOB/S.No references on one item, a sibling without those references, batches, orders, tax evidence, ledger bill allocations, an unnamed inventory entry, Unicode and an unknown UDF.

Validation: 73 Tally/source-refresh/compression regression tests passed, plus 26 ingestion tests passed, including the new legacy-ID collision guard and assertions on database update payloads. Ingestion tests use a simulated database; no production MongoDB write was used as proof. Targeted ESLint passed. Local HTTP tests use simulated Tally/application servers. The original XML round trip is checksum verified; large-voucher limits and rejection behavior remain tested.

## Cutover acceptance

Deploy the matching hosted readers/normalizer/identity guard first, retain the working exporter configuration, then install bridge 1.0.12 while preserving bridge-data. Keep report-only enabled. Compare a common bounded period from live Tally and the working exporter, including multi-item vouchers, multiple JOBs, cancelled/optional records and edits. Reconcile old voucher and item identities with posting history before source ingestion into existing records. Require matching selected-voucher identities/versions, item counts and source totals, plus field differences explained from raw XML. Test an unchanged repeat and one genuine edit. Only then make the direct bridge primary; ERP auto-posting is a separate decision.

Until that live evidence and identity mapping exist, the accurate answer is: **the corrected bridge can retain these richer structures, but this session does not certify complete live database parity or authorize an immediate cutover.**
