# Approval of changes to posted dispatch vouchers

The ERP contract is the supplied `/Users/amreshkumar/Downloads/dispatch-api.md`, section 6.4: `PATCH /api/dispatch-service/transactions/:id`. The older `dispatch-api-integration.md` describes read-only endpoints; it is not the complete developer reference.

In Dispatch → Review queue, a voucher marked `SOURCE_CHANGED_AFTER_POST` shows previous ERP values and revised source values. A signed-in dispatch user must tick explicit approval and supply a note. Approval updates the existing transaction primary key. Rejection records the decision and leaves ERP unchanged. Automatic posting cannot approve amendments.

Supported source corrections: dispatch date, quantity, rate, PO number and linked delivery notes. Quantity changes also send the effective quantity (zero for invoice-only entries); quantity/rate changes include the calculated job value. Readback must match both the approved fields and the retained ERP baseline before the app marks the entry posted.

Quantity increases on standard dispatches also require a freshly verified linked order with sufficient remaining quantity. Existing effective-quantity overrides require manual reconciliation; approval cannot silently replace them. Job values use decimal-string multiplication. Nonbillable records cannot receive nonzero rates.

For invoice-only entries, quantity or DN-link amendments recheck the complete invoice allocation against fresh verified delivery notes. Unresolved sibling invoice items block allocation changes. References may identify the source voucher or its ERP challan, but must resolve to one delivery note. A physical invoice cannot gain DN links without reconciling its dispatch type and counted quantity separately.

The app retains the previous source snapshot on the first change and preserves it across further unapproved uploads. Review uses a hash of the source version, proposed patch and fresh ERP data. A changed snapshot invalidates approval. The existing voucher lease prevents overlapping syncs/writes. The reviewer, note, previous values, patch intent and verified result are persisted in the amendment record and audit history.

An uncertain PATCH is never automatically resent. The review screen provides a GET-only verification action. If the source changes again while an earlier update is uncertain, verifying that earlier update leaves the newer revision awaiting its own approval.

Party, item, job card, challan identity, unit, description and voucher type/number changes remain blocked, because the documented PATCH does not support safely applying them. Split allocations, missing ERP IDs and legacy changed rows without retained previous source data also require manual reconciliation. A number received under a different Tally GUID is held within the same company, voucher type and financial year; it cannot silently create another ERP entry.

Server write enablement and LIVE source restrictions still apply. No live ERP write was used to validate this implementation. The ERP contract does not document conditional updates or atomic version checks: the app rechecks fresh data immediately before its update, but cannot guarantee exclusion of concurrent edits made directly in another ERP client.
