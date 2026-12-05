# Repair manual dispatch JOB quantity updates

Live evidence checked on 5 December 2026. OCR's manual submission previously
created ad-hoc transactions without an internal job-card ID. Transaction
readback succeeded, while the ERP dispatch form's item quantity remained zero.
The OCR fix resolves entered JOB/S.No using live FMS, sends canonical identity
and `isAdhoc:false`, and checks the actual ERP item balance before POSTED.
This code still needs deployment to the hosted OCR application.

## ERP backend work (Replit)

Inspect the existing routes, schema and balance calculation before editing.
Provide an authenticated, audited update of an existing transaction's item
mapping, including clearing `isAdhoc` after verifying its destination identity.
Require the existing transaction ID, correct internal job-card ID, exact buyer
and product/FMS allocation. Handle quantity exceptions explicitly. Keep its
physical/effective quantities, documents, rates, values and primary key intact.
Recalculate any derived dispatch/order balance atomically and make a retry
idempotent. Never create a replacement dispatch or directly overwrite a raw FMS
counter to disguise an unlinked ledger.

Live requests established these current limitations:

- Native `PATCH /api/dispatch/transaction/4286` returned 404, although service
  primary-key readback found that transaction.
- Service `PATCH /api/dispatch-service/transactions/4286` with
  `{"jobCardNo":1709,"jobCardId":1810}` succeeded. That missing internal link
  is now repaired; all quantities/documents were verified unchanged.
- Service PATCH with `{"isAdhoc":false}` returned 400,
  `No updatable fields provided`. Transaction 4286 remains ad-hoc and the ERP
  form still reports zero dispatched. This repair is incomplete.

## Exact acceptance examples

JOB 1709 / S.No 3228 is FMS item 18724, internal job-card ID 1810,
JAIN PRAKASH WEEKLY NEWS PAPER DECEMBER 1ST ISSUE 2026,
ALL INDIA S S JAIN CONFERENCE. Existing transaction 4286 carries challan 2190,
DN POPL/1510/26-27 and physical/effective quantity 24,584. After mapping, the
ERP `GET /api/dispatch/all-items?clientName=ALL%20INDIA%20S%20S%20JAIN%20CONFERENCE`
must show 24,584 dispatched and 16 pending against its order quantity 24,600.
It must retain transaction 4286 and a single physical dispatch of 24,584.

JOB 1636 / S.No 3120 is FMS item 18424, internal job-card ID 1737. Its two
existing physical DNs are transactions 3915 (30) and 3872 (25,041).
The titles are shortened/misspelled relative to the canonical FMS product;
reconcile those exact existing rows against the approved source before mapping.
Invoice transaction 4222 bills 25,071 with zero additional effective quantity.
Do not count that invoice as another physical dispatch. The physical total is
25,071 against an order of 25,070; preserve this one-unit exception for explicit
review rather than changing the source or master quantity.

Do not link transaction 4298 (invoice 2752/2026-27, Brandict Catalog, 9,200)
to JOB 1646 / S.No 3130 (T-Shirt Belly Wrap). The user confirmed Brandict's job
card is not complete yet. Keep it pending correct mapping.

Private before/after evidence and repair plans are in ignored
`output/dispatch-screen-20261205/`. Durable repair intents and responses are in
MongoDB `dispatch_manual_link_repairs`. Existing operations only verify; they
never automatically resend an uncertain PATCH.
