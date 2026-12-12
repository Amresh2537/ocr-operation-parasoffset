# Dreamland and Prachi resolution plan

This plan covers 110 Dreamland and 42 Prachi saved pending physical items. The action list was read from the application database on 12 December 2026. These are saved holds, not a fresh declaration of posting eligibility. No ERP transactions, source entries, aliases or posting policies were changed during this review.

## 1. Restore ERP reads: application fix completed

Ordinary GET requests that receive an explicit bearer HTTP 401 now retry once with the existing authorized service credential. Writes and HTTP 403 responses never use this fallback. The aliases endpoint continues to use its required bearer key.

Live smoke verification through the updated application client succeeded for Dreamland JOB 1279 orders, Prachi JOB 1558 transactions and the canonical Prachi alias lookup. Dreamland order 2125 remains corrected: 3,000 ordered, 936 dispatched, 2,064 pending. The upstream orders bearer-authentication issue remains for the ERP developer to fix; it no longer has to block app reads that the existing service credential is authorized to perform.

## 2. Register missing exact buyer aliases: ERP/client administrator

The current registry returns empty alias lists for canonical clients. Register each confirmed source label against its existing client ID, then verify that querying the source label returns that same canonical ID and name:

| Canonical client ID | Canonical name | Source label to verify and register |
| --- | --- | --- |
| 40 | DREAMLAND PUBLICATIONS | DREAMLAND PUBLICATIONS, DELHI Board BooK |
| 92 | PRACHI (INDIA) PRIVATE LIMITED | PRACHI (INDIA) PRIVATE LIMITED(DELHI) |
| 59 | INNOVATIVE PRE-PRESS & PRINT PVT. LTD. | INNOVATIVE PRE-PRESS & PRINT PVT. LTD., DELHI |

The Dreamland label already has an exact, established application mapping. Registering it in ERP makes the central registry consistent too. No blanket city-suffix removal is proposed. A documented alias-write endpoint or the ERP client-management screen is needed; the supplied API documents GET only. This review did not create aliases.

The application parser has also been updated for the actual ERP response: `canonicalClientName` and `aliasNames`, alongside legacy string-array responses.

## 3. Reconcile Prachi order 2120 against the physical source

Fresh ERP transaction evidence for JOB 1558, LKG MY FIRST BOOK OF ACTIVITY:

| ERP transaction | Delivery note | Challan | Physical quantity |
| --- | --- | --- | ---: |
| 4126 | POPL/1500/26-27 | 2176 | 4,920 |
| 4294 | POPL/1513/26-27 | 2192 | 5,544 |
| 4295 | POPL/1513/26-27 | 2192 | 5,200 |
| Total | | | 15,664 |

The application's stored original source contains both the 5,544 and 5,200 item lines under the same JOB 1558 / S.No 2986. Both were submitted through explicit manual approval. Their source descriptions contain different packing calculations and different ISBN text. Therefore the repeated DN does not by itself prove an ERP duplicate, and neither transaction should be removed automatically.

Compare the original POPL/1513/26-27 document and the customer PO with these two source lines. If one line is wrong, correct the source identity and reconcile the specific existing ERP primary key through the supported audited ERP correction/reversal workflow. If both physical lines are genuine, obtain the approved PO/order revision or explicit excess authorization for the real total. Do not reduce a real dispatch merely to fit the 10,400-unit order, or post the same physical quantity again.

## 4. Verify delivery notes before invoice billing: application workflow

After aliases and source identities are correct, read current JOB/S.No and product evidence, process unrecorded delivery notes first, and verify their ERP transaction IDs and quantities. Attach invoices to those verified deliveries with zero additional physical quantity. Existing or uncertain ERP attempts must be verified rather than resent. Source changes after posting require amendment of the existing transaction.

For example, Dreamland invoice 2773/2026-27 still has saved linked-DN/allocation holds. Correcting order 2125's capacity does not itself satisfy these holds.

## 5. Process report-only items through explicit client authorization

Use the existing client-scoped received-data/MCP queue after the business blockers are resolved. `dispatch_process_pending` accepts the exact company and buyer and uses the existing versioned, durable voucher workflow. Its authorization is specific to the requested customer and does not require changing the original report-only flags. The run verifies DNs before invoices, duplicates, source versions, cumulative capacity and ERP readback.

The current Check against new rule button rechecks historical/report-only items but automatically posts only eligible live items. Rechecking alone does not authorize the remaining report-only items for posting. No client processing run was started during this review.

## 6. Fill missing ERP quantities from verified source

Dreamland JOB 1658 items FRUITS, ANIMAL and MY BODY PADDED still have blank order and pending quantities in the native ERP balance response. Confirm their intended quantities from the PO/job source and correct the ERP records. A blank quantity must not be converted into an invented zero.

## Record-by-record follow-up

See `dreamland-prachi-resolution-actions-2026-12-12.json` for all 152 pending item IDs, document references, saved blockers and suggested next actions. Recheck after each upstream correction; only verified post/readback results count as completion.
