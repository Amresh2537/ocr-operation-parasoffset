# Existing ERP record corrections

The updated integration supports the supplied Dispatch/FMS API contracts for
billing eligibility, transaction identity and FMS serial numbers. These changes
do not alter Google Sheet ingestion or approval behavior. They do not themselves
repair or redeploy any live ERP record.

## Invoice linking

A freshly verified DN/invoice allocation attaches invoice numbers, source-derived
rate/value and `isBillable: true` by PATCH to the existing physical transaction.
The PATCH contains no quantity fields. Missing billing evidence, wrong parties,
ambiguous allocation and document collisions remain blocked. An uncertain write
is verified rather than resent. Invoice completion requires saved billing
eligibility to be true, including for non-adhoc deliveries.

Existing pending plans, including Penguin transaction 3660, are not replayed.
Use the explicit billing correction below and then verify the original app entry.

## Explicit MCP correction workflow

1. Call `dispatch_preview_erp_correction` with `kind`, `erpId` and `patch`. It
   reads the existing record by immutable database ID and returns `baseline`,
   `patch` and `token`. Preview requires `dispatch:read`.
2. Review those exact values. Call `dispatch_apply_erp_correction` with the same
   inputs and token, `approved: true`, and a review `note`. Application requires
   `dispatch:post` and the server ERP write switch. No source correction tool
   silently edits an ERP master.
3. Retain the returned `operationId`. If the result is `VERIFICATION_REQUIRED`,
   use `dispatch_verify_erp_correction`. This sends GET only to ERP. Repeating
   application with the original token also verifies the persisted operation
   without sending another PATCH.
4. Once verified, use the original entry's verification/recheck workflow to
   reconcile its saved status. ERP correction does not manually mark an invoice
   posted or rewrite original source evidence.

Billing preview example for the already identified Penguin transaction:

```json
{"kind":"transaction","erpId":3660,"patch":{"isBillable":true}}
```

Identity example (substitute the verified transaction database ID):

```json
{"kind":"transaction","erpId":1203,"patch":{"challanNo":"1971"}}
```

JOB reassignment requires both `jobCardNo` and `jobCardId` in the identity patch,
plus the source `companyKey` when applying. The target must match the buyer and
item and have a unique destination order with sufficient capacity. Source and
destination orders use the application's existing order locks, and fresh
capacity is checked again under those locks. This workflow does not infer an
excess override or reassign adhoc/return transactions; those need separate order
reconciliation. Challan/JOB fields cannot be combined with billing, document or
quantity changes in one PATCH.

FMS renumbering example (only when the ERP master itself is wrong):

```json
{"kind":"fms","erpId":16552,"patch":{"serialNumber":2582}}
```

An invoice's wrong printed S.No reference normally needs a source correction to
the correct existing FMS entry, not renumbering that master. FMS serial edits use
`PATCH /api/fms-service/entries/:id/serial-number` and readback uses
`GET /api/fms-service/entries/by-id/:id`. The fiscal-year FMS cache is invalidated
after an update attempt.

## Audit and uncertainty

`dispatch_erp_corrections` records the actor, note, baseline, exact patch,
operation ID and verified result before and after an update. A persisted record
lock prevents competing explicit corrections. Uncertain operations retain that
lock until verified; they have no automatic replay or expiry. A definitively
rejected API request is recorded as `REJECTED` and is never automatically resent.
If a process stops after intent persistence, reconcile by operation ID before
considering a new request. Existing automatic ERP writers retain their own
leases; the ERP API does not offer conditional compare-and-swap updates, so
external concurrent edits can still require manual reconciliation.

Service reads prefer `GET /api/dispatch-service/transactions/by-id/:id` and
reject a different primary key or a changed physical snapshot. Legacy native
history remains a fallback for unavailable endpoints or omitted flags, with
identity/value checks before joining flags.

Standalone source challan amendments also use primary-key PATCH/readback. A
revision mixing challan identity and quantity/document changes remains held for
separate reconciliation rather than partially applying a mixed PATCH.

## Live acceptance still required

Run against the deployed API only when live repair is requested. For transaction
3660, confirm that billing changes to true while the primary key, both document
numbers, challan 1971 and physical/effective quantity 3,005 remain unchanged.
Then verify the original Penguin invoice/DN pair without creating a dispatch.
Confirm ERP audit entries and unchanged order totals. Integration tests use
mocked network/database boundaries and do not establish deployed PATCH behavior.
