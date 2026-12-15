# Auto-post reliability review — 15 December 2026

Read-only classification at 10:11:23 IST of source-present pending non-charge rows for the configured company, document dates from 1 April 2026. No ERP posts, source edits, global quantity approvals or historical corrections were performed.

The query found 5,946 pending non-charge rows. Of those, 1,453 have numeric printed JC and S.No. These references being present does not establish that they uniquely match a current ERP FMS item in the correct financial year. This classification uses saved reasons; it is not a fresh ERP validation of all rows.

Each of the 1,453 rows was assigned one primary category, in the order used by the diagnostic:

| Primary category | Rows | Required resolution |
| --- | ---: | --- |
| Quantity | 414 | Reconcile already-counted deliveries and remaining capacity; use a client-authorized cumulative tolerance where applicable. |
| ERP allocation | 360 | Resolve the unique FY/JC/S.No FMS allocation or its explicit conflict; do not substitute an unrelated order. |
| Document conflict | 469 | Identify the exact existing ERP item and reconcile its billing/identity instead of resending a dispatch. |
| Delivery dependency | 91 | Verify/post the dependent deliveries, reconcile quantities and link invoice billing with zero additional physical quantity. |
| Source review | 13 | Resolve the source-version or allocation conflict. |
| Other blocker | 106 | Follow the specific saved reason, including connection/pagination failures and multi-product charge allocation. |

Examples illustrate why one blanket change cannot authorize every row:

- Invoice 1300, JC 671 / S.No 1308: saved ERP validation found zero matching FMS items in the applicable year.
- Invoice 1328, JC 664: existing ERP invoice items have quantities 12,600 and 1,050; exact line reconciliation is required before recording another dispatch.
- Invoice 1454 / DN 799: saved ERP delivery quantity is 5,350 versus invoice quantity 5,250. A reference match alone cannot resolve the 100-unit difference.
- Invoice 1641 retained a changing ERP pagination total error.

## Technical correction

The shared ERP orders/transactions list reader now starts one complete fresh GET scan when pagination totals change during concurrent ERP activity. It discards the failed scan's partial rows. Persistent instability stays held. Malformed pages, wrong page numbers, repeated IDs and transport/write failures do not trigger this retry. The reference-usage endpoint recognizes an exhausted shared retry and does not multiply retries for this case.

Regression tests cover successful recovery, persistent instability, partial-page rejection, and existing no-replay write behaviour. This is a code correction; it does not change any live posting record or business tolerance.

## Work needed for dependable automatic posting

1. Ensure edited Tally vouchers reach the Sheet and app before re-evaluation; the configured Sheet-to-app worker currently uses a four-hour interval.
2. Verify a unique fiscal-year/JC/S.No item, then evaluate current ERP quantity, document ownership and invoice dependencies.
3. Process pending DNs before invoices; count physical quantities once and bind the billing record to verified DN IDs.
4. Apply executable client rules saved through MCP without redeployment. Guidance-only prose requires assistant reasoning and cannot authorize arbitrary automatic changes.
5. Resolve historical duplicates/changed records by immutable ERP IDs, preserving unknown write attempts for readback verification.

No claim of 100% posting success is justified until source discrepancies and ERP allocation conflicts are resolved. The operational goal is that every eligible entry posts and every remaining hold names the exact evidence/rule needed.
