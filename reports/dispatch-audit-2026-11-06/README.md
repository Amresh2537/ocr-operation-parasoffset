# Dispatch reconciliation audit — 6 November 2026

The current process cannot yet be confirmed complete or clean. Received data covers April only; every active line is report-only, and the audit contains no successful new POSTED events for the requested voucher-date period.

Scope: 1 February–6 November **2026**, assuming the current year. Database snapshot completed at 10:54 IST; independent ERP reads completed at 10:57 IST. These are observations of an active system, not a transactionally frozen snapshot. A reconciliation batch was marked RECEIVING during the audit. No application, database, bridge configuration or ERP records were modified by this audit. Existing local application edits were left intact.

## Received data

| Record type | Vouchers | Active item lines | Dates received |
| --- | ---: | ---: | --- |
| Delivery Challan (delivery notes) | 179 | 342 | 1–28 April 2026 |
| GST SALE (invoices) | 281 | 542 | 1–29 April 2026 |
| Total | 460 | 884 | April only |

No February, March or May–November documents are present in this database snapshot. Absence here does not establish whether such documents exist in Tally. Their receipt and completeness remain unverified.

Within the received numbering ranges there are no internal sequence gaps: invoices 1/2026-27 through 281/2026-27 and delivery notes POPL/1/26-27 through POPL/179/26-27. All received documents' stored source item counts match their active item-line counts. Neither result establishes that all source documents were fetched: documents outside those ranges and earlier financial-year series are not covered by these checks. The complete Tally index total is not available in the received bridge metadata.

## Current processing status

| Status | Delivery-note lines | Invoice lines | Total | Meaning |
| --- | ---: | ---: | ---: | --- |
| REVIEW_REQUIRED | 301 | 434 | 735 | Current rules require review; some may become automatic after source/matching fixes |
| SOURCE_CHANGED_AFTER_POST | 24 | 27 | 51 | Reconcile source with existing ERP evidence before any resend |
| ERROR | 2 | 2 | 4 | Technical/job lookup failures; retry alone does not prove missing job data |
| ALREADY_RECORDED | 15 | 79 | 94 | Existing ERP evidence; these are not new automatic writes |
| POSTED | 0 | 0 | 0 | No current successful new writes |
| READY_TO_POST | 0 | 0 | 0 | No current clean candidates awaiting posting |

All 884 active lines have reportOnly=true: 314 are labelled LIVE and 570 RECONCILIATION. The local DISPATCH_WRITE_ENABLED configuration is false; this does not establish the hosted server's setting. Report-only itself prevents these rows from automatic posting. Historical READY_TO_POST audit events exist, but they do not establish current readiness or a successful write. Historical audit events repeat lines and must not be counted as distinct records.

## Independent ERP verification

Read all 3,211 transactions returned by the paginated ERP list and checked the 94 completed item lines. 91 have document and physical-line matching evidence under the existing matching rules. This checks duplicate identity/item/quantity evidence; it does not validate every invoice field, taxes, rates, addresses or complete source fidelity.

Three delivery notes marked completed could not be established against their own DN identity:

| Source delivery note | Quantity | ERP evidence requiring review |
| --- | ---: | --- |
| POPL/80/26-27 | 1,085 | Same challan 11010 matches transaction 232, which names **POPL/100/26-27**, invoice 111/2026-27 and 14 April rather than source 13 April |
| POPL/108/26-27 | 6,048 | Same challan 11190 has transaction 256 and invoice 128/26-27, but its DN number is blank |
| POPL/176/26-27 | 5,022 | Same challan 11317 has transaction 413 and invoice 280/2026-27, but its DN number is blank; a separate zero-quantity BILL CANCELLED transaction also exists |

Do not resend these to resolve missing DN links; first reconcile the existing transactions and source documents.

Across the 94 completed lines, 88 have at least one audit concern. Counts overlap:

- 64 have different source/ERP party text. These include possible aliases and naming differences; they are not all proven wrong parties.
- 6 have different ERP dispatch and source voucher dates. A later invoice date can be valid and requires document context before correction.
- 37 lack a stored verification timestamp.
- 32 retain blocking or technical flags. A pending-balance flag on an existing dispatch may reflect the dispatch already consuming that balance; it is not alone proof of an incorrect write.
- 3 lack a matching DN document identity as described above.

The remaining 6 completed lines have no issues detected by this limited check; they are not certified complete invoice audits or new clean writes.

## Open issues and correction paths

The largest stored blocking reasons across active lines are missing_dispatch_order (626), chalan_date_mismatch (188), multi_chalan_dedup_gap (123), missing_chalan (106), qty_exceeds_pending (105), dn_referenced_never_written (31), and dn_invoice_qty_mismatch (28). Counts overlap and some belong to completed rows; they must not be added together or interpreted as distinct incorrect invoices.

Four ERROR lines are POPL/97/26-27 (two items, stored job 4141), invoice 28/2026-27 (job 1955), and invoice 106/2026-27 (job 2135). All carry a generic integration_not_configured flag whose actual reason is Job not found. POPL/97's first description contains V.P.K.O #4482 while its stored job is 4141; this is a candidate capture inconsistency requiring source verification, not sufficient evidence to replace the job automatically.

Existing open-row corrections preserve immutable source evidence and save reviewer overrides with audit history. Same-version source recovery can enrich eligible unattempted records. SOURCE_CHANGED_AFTER_POST also includes source/fingerprint changes after an existing-record match; it does not establish that this application originally wrote the record or that the business document itself changed. Posted, attempted and uncertain records require reconciliation against existing ERP transactions before correction or reposting.

## Requirements assessed in code

- **Separate identification/order:** the register distinguishes voucher types and uses natural numeric voucher ordering. The exported lists below separate delivery notes and invoices and order them by date, voucher number and source item index. No application tab changes were made in this verification phase.
- **DN-first processing:** not guaranteed. The bridge streams source-index batches; processing workers consume supplied IDs concurrently; automatic review and maintenance select by updated time. There is no global phase/dependency barrier ensuring all required DNs finish before invoices.
- **Later invoices:** the payload supports Only for Invoice with linkedDnNos, using the invoice's own date. Linking does not require equal DN/invoice dates. However, reused-challan date-conflict rules can block differences over one day, so this scenario is not fully verified end to end.
- **DN correctness:** linkedDnConflicts searches a local document by company and voucher number without requiring DN type, then looks up ERP transactions by challan. Quantity comparison only covers one DN reference with one transaction; multi-DN and multi-item allocation is not fully checked. It does not prove that every returned transaction belongs to the referenced DN and source item.
- **Completed correctness:** exactTransactionMatch does not enforce DN identity/type/date and only compares invoice numbers when both sides supply one. Existing-invoice matching can classify date/party discrepancies as visibility flags. Completed status therefore cannot serve as a full correctness certificate. The three DN exceptions illustrate why a stricter independent identity check matters.
- **Clean-write reporting:** the dashboard's automatic-write metric counts POSTED audit events by actor, rather than distinct lines with no prior human intervention. It is not sufficient alone to prove no-touch automation. No POSTED audit events were found for this requested voucher-date scope.
- **Bridge completeness:** stored bridge health reports failures, including an HTTP 500 acknowledgement and Tally timeouts. More recent report-only batches were durably recorded, but a completed full source reconciliation has not been established. No new documents appeared during the initial 15-second observation; that short check is not proof the bridge stopped permanently.

## Next work, in dependency order

1. Establish a successful complete Tally reconciliation for 1 February onwards, spanning both financial years, and compare source voucher IDs/counts with received data. Preserve report-only until coverage and accuracy are established.
2. Resolve the three incorrect/unproven completed DN links and review the 51 source-change cases against their existing transactions, without duplicate writes.
3. Enforce DN-first scheduling and precise DN/item/quantity allocation, while supporting invoice dates later than DN dates.
4. Re-evaluate open records using corrected source evidence and ERP matches. Route only unresolved ambiguity, missing evidence and actual inconsistencies to reviewers; keep technical failures separate.
5. Verify a controlled automatic write with read-after-write checks, full relevant field comparison, distinct-line audit attribution and a coverage reconciliation before claiming clean automation.

These are follow-on changes, not changes already deployed by this audit.

## Evidence files

- [Delivery notes, 342 lines](delivery-notes.csv)
- [Invoices, 542 lines](invoices.csv)
- [All unresolved lines, 790 lines](manual-review.csv), including review, source-change and technical states
- [Completed lines with concerns, 88 lines](completed-exceptions.csv)
- [Database counts, flags, coverage and sync metadata](summary.json)
- [ERP verification and per-line evidence](erp-verification.json)
- [Selected received line data](records.json)

Validation: 32 existing dispatch rule, invoice reference, duplicate, posting-lock and pipeline tests passed. The scripts perform reads only against remote services and write local audit artifacts. No claim is made that fixture tests establish production correctness.
