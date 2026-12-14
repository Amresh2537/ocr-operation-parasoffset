# Dispatch health review — 14 December 2026

Read-only live ERP/database review. No vouchers posted, retries submitted, historical records changed, or global settings changed during this audit. The workspace still contains the earlier Prachi repair awaiting deployment.

## Current operation

- Automatic posting and invoice billing policy enabled.
- Background worker heartbeat advanced from 2026-12-14T05:48:18.463Z to 2026-12-14T05:48:48.468Z; worker active.
- The HISTORY queue was processing, cursor 983; its saved totals were 0 posted, 1733 held and 582 errors. These are cumulative row outcomes for that run, not newly created ERP records. A running worker does not prove successful automatic posting.
- Seven source rows remain VERIFICATION_REQUIRED. Examples: invoices 2452 (lookup timeout), 2740 (ERP HTTP 500), and 2565 (existing nonbillable record). They require verification of the existing attempt, never blind reposting.

## ERP evidence and limits

A complete ledger scan read 4258 ERP transactions and matched 716 primary ERP IDs retained on application source rows with posting attempts. This checks those primary IDs; it is not exhaustive coverage of every ERP record or every historical split. Seven retained IDs were absent from the current list; direct lookup of 3523 also returned no record. Historical deletion/replacement needs reconciliation before drawing a cause.

- No invoice-only entry in this checked set added nonzero effective physical quantity.
- No binding mismatch was found for the posted invoice requests retaining linkedDnIds. Legacy invoices without those IDs were not included in that binding check.
- Ninety physical Delivery Note/Invoice entries had mismatched or zero effective quantity. Their ERP creation dates range from 11–19 November; none of these flagged records was created in the preceding 24 hours. Primary-key lookup confirms example #3538: DN POPL/973/26-27, physical dispatch 1,008 but effective quantity 0. This is historical ERP evidence, not proof the current automatic writer created new corrupt records.
- Three duplicate-looking groups were reviewed against source data. DN 1479 contains different ISBN source items, not proven repeated writes. Invoices 2642 and 2673 contain distinct service-charge source lines, so repeated generic ERP labels are not duplicate proof. However, primary-key ERP reads show those old manually submitted charge records added physical quantity (graining 6,000 each; exposing 4 each). Historical correction requires exact allocation and audited before/after verification.

## Validation

854 dispatch tests passed, one skipped. Current regression coverage includes the Prachi 1534/1536 + invoice 2819 flow, invoice-only effective quantity zero, binding both verified delivery IDs, idempotent retry, cumulative capacity and charge allocation. This does not establish that the production worker is executing the uncommitted repair.

Conclusion: background processing is alive and the repaired Prachi transaction is verified, but automatic posting is not fully healthy. Unconfirmed attempts, older ERP quantity/charge records, source/allocation holds and deployment of the current repair remain outstanding.
