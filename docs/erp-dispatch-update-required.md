# ERP dispatch updates required

## Update on 24 November 2026

The newly supplied API references document billing, challan/JOB identity and
FMS S.No update contracts. Client support and an audited MCP correction workflow
have now been implemented; see [existing ERP record corrections](dispatch-erp-corrections.md).
The observations below are historical checks from 23 November, not a claim
that these fields remain unsupported by the updated server. No live billing
correction or deployment was performed as part of this code update.

## Verified on 23 November 2026

The deployed OCR MCP server is version 1.4.2. JOB 1386 returns Surbhi transaction 3566 (2,180 units, challans 1498,1499,1534) and separates Pinwheel orders 13,14,18 as numbering clashes. Invoice 2565 returns effective challan 1971 and an accurate pending billing reason.

The live Penguin source pair is invoice `2565/2026-27` and DN `POPL/1402/26-27`, JOB 1310, S.No 2582. ERP order 1996 has 3,000 units. Existing transaction **3660** carries both documents, challan 1971, physical/effective quantity **3,005**, rate **28.31**, value **85,071.55**, and PO **4500052583**. Native ERP history still reports `isBillable: false`.

A scoped request to `PATCH /api/dispatch-service/transactions/3660` with only `{"isBillable":true}` returned **400 `No updatable fields provided`**. Fresh readback confirmed the flag remains false and the physical quantity remains 3,005. No replacement transaction was created. Private before/after evidence is in ignored `output/dispatch-nov22-20261123/`.

## Work in the Replit ERP server

Inspect the actual route, validation schema, storage implementation and transaction model before editing. The ERP source is not in this integration repository.

1. Extend the authenticated primary-key transaction PATCH contract to support boolean `isBillable`. Validate the type, distinguish an omitted field from `false`, persist the existing row and return its saved value. A billing-only update must preserve quantity, effective quantity, order totals, document links and transaction primary key. Preserve the existing authenticated access controls and audit the change.
2. Expose saved billing and link flags consistently in service responses, or retain a documented native-history readback contract. A successful response alone must not substitute for persisted verification.
3. Establish an explicit existing-transaction contract for challan/JOB/S.No corrections. Check real schema names and relationships first; S.No may live on FMS rather than on the transaction. Validate buyer, job-card ID, item and allocation, reject conflicting document identities, and recalculate affected order totals atomically if an order changes. Do not merely add these fields to the OCR client's allowlist.

## Billing repair after the ERP change

Re-read transaction 3660 and verify the identity and values above. Save a before snapshot, then update **only** its billing eligibility to true. Read both service and native history again. If the outcome is uncertain, verify the existing row rather than repeating a physical dispatch.

Once native history confirms billing eligibility, run from this integration repository:

```sh
node scripts/repair-penguin-1310.mjs
node scripts/repair-penguin-1310.mjs --apply
```

The first command is read-only. The apply command uses existing reconciliation guards to settle the saved pair; it must retain transaction 3660 and one physical quantity of 3,005.

## Required verification

- `isBillable` true/false persists on the same transaction; missing fields leave it unchanged and invalid types fail.
- Billing-only updates leave physical quantity and cumulative order totals unchanged.
- Duplicate document numbers and wrong-party identity edits are rejected without partial changes.
- Unchanged identity edits are idempotent; supported corrections have an audit record and fresh readback.
- Invoice 2565 settles only after its existing ERP billing flag is verified true.
- Posting the companion document adds no dispatch or quantity.
- Existing lookup, pairing and cumulative tolerance tests remain passing. The integration's 48 targeted regression tests passed before this follow-up; deployed JOB 1386 lookup and invoice challan readback were also freshly verified.

Do not delete/recreate transaction 3660, mark the invoice posted manually, disable billing verification, or change unrelated client/order/source data to bypass the missing API capability.
