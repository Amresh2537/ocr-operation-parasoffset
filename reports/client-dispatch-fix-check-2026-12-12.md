# Dreamland and Prachi fix verification

Checked 2026-12-12T10:14:32.731Z. Read-only: no ERP or database writes.

## Confirmed ERP fix

Dreamland JOB 1279, order 2125 now returns ordered 3,000 / dispatched 936 / pending 2,064. Both dispatch-service orders and native dispatch all-items agree. The old zero-order/zero-pending defect is corrected in this record. A quantity-only check for the pending 763-unit item passes (projected total 1,699 against 3,000); this does not establish full posting eligibility.

The native balance endpoint returns 65 Dreamland and 33 Prachi rows. All 62 Dreamland rows with numeric quantities and all 33 Prachi rows have pending quantities consistent with max(0, ordered minus dispatched). Three Dreamland rows under JOB 1658 (FRUITS, ANIMAL and MY BODY PADDED) still have blank order and pending quantities; these were excluded from arithmetic verification. The specific Dreamland order 2125 is corrected.

## Outstanding findings

- The local configured dispatch bearer key still receives HTTP 401 on orders and both aliases queries. The existing service key receives HTTP 200 on the checked order, FMS, transaction and native balance GETs. The developer's successful curl therefore does not establish that the local app has the same accepted credential.
- Saved application statuses still contain 110 pending physical Dreamland items (106 report-only) and 42 pending physical Prachi items (all report-only). These are stored statuses, not the outcome of a complete fresh re-evaluation.
- Saved Dreamland invoice 2773/2026-27 still has linked-DN/source-allocation holds in addition to its stale zero-pending flag. The corrected quantity alone cannot establish that it can post.
- Prachi order 2120, JOB 1558, LKG MY FIRST BOOK OF ACTIVITY, currently reports 10,400 ordered and 15,664 dispatched, pending zero. This is an observed over-dispatch aggregate; this read-only check does not establish whether it reflects allowed excess, duplicate quantity or another ERP allocation issue.
- Prachi saved holds also include linked-DN verification, missing ERP item resolution and source/S.No review. Some current items exceed the 10,400-unit FMS quantity; full allocation, saved tolerance rules and existing delivery evidence must be evaluated together.

## Conclusion

The ERP quantity-calculation fix is verified on the inspected endpoints. Both clients are not yet fully clear for application posting. Authentication and remaining item-specific holds need resolution; nothing was re-posted.
