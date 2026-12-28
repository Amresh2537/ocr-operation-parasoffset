# JC 2185 / S.No 4135: existing dispatch blocked by ERP pending projection

Verified with live, authenticated ERP GET requests on 26 December 2026.
No ERP or MongoDB records were changed.

The source invoice is `56/2026-27`, dated `2026-04-07`, challan `10989`.
The production allocation belongs to FY 2025–26: FMS entry `4405`, JC `2185`,
S.No `4135`, `TAG WILD MUSK`, buyer
`KNIT INDIA APAREL PVT LTD (SHEIKH BROTHERS)`. Its internal `jobCardId` is null.

Fresh ERP responses disagree:

| Read | Recorded quantity | Pending quantity |
| --- | ---: | ---: |
| Transaction `706` | 48,000 physical/effective | — |
| Dispatch order `452` | 48,000 | 3,000 |
| Native `/api/dispatch/pending` sheet projection | 0 | 51,000 |

Transaction `706` has invoice `56/2026-27`, challan `10989`, order ID `452`,
rate `0.80`, value `38400`, `dispatchType: Invoice`, and `isAdhoc: false`.
The transaction list filtered by JC 2185 returned five records; only transaction
706 has product `TAG WILD MUSK`. Order 452 has quantity 51,000 and status Partial.

The pending endpoint's exact buyer/product/JC row instead has
`source: sheet`, `job_card_id: null`, `dispatch_order_id: null`,
`dispatched_qty: "0"`, and `pending_qty: "51000"`.
The `/api/dispatch/all-items` response contains no JC 2185 row for this buyer.

`readDispatchItemBalance` in `src/lib/dispatch-erp-client.js` uses the pending
endpoint for legacy items without an internal job-card ID.
`planManualDispatch` in `src/lib/dispatch-manual-summary.mjs` recognizes the
existing invoice but correctly blocks because that balance disagrees with
the transaction history. The screenshot's zero comes from this ERP response.

The ERP backend must reconcile its legacy sheet balance projection with the
existing order and physical transaction, using the verified FY/FMS allocation,
buyer, product and PO `KIAPL/PO/78/25-26`. Do not assign a current-year reused
job-card ID or create another transaction. Preserve transaction 706 and all
its physical and financial fields. The pending projection should agree with
order 452: 48,000 dispatched, 3,000 pending.

After that correction, review the source with JC 2185, S.No 4135 and confirmed
FY 2025–26, then obtain a fresh summary and reconcile as Already recorded.
Acceptance requires zero additional physical quantity, transaction 706 retained,
and no new ERP transaction. This repository contains the OCR client; the ERP
pending-route implementation must be fixed in the ERP backend.
