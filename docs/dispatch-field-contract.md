# Dispatch posting fields and verification

Updated 14 December 2026. This contract applies to the shared dispatch writer used by the UI, automatic workers, Claude fallback and MCP. It defines future requests; it does not claim historical ERP records have been repaired.

## Source, request and ERP response are different records

### Explicit direct manual submission

The reviewer's **Approve & submit** action resolves the entered JOB and S.No
against fresh fiscal-year FMS data before sending the displayed corrections.
It requires one ERP item identified by financial year + JC + S.No. Tally
customer, product title and item-code differences do not block that unique
identity. It uses the canonical ERP customer, product and internal job-card ID,
and sends a non-adhoc
entry. An explicitly selected order must belong to that item; a unique matching
order is reused and an order is not created. Reviewer-approved business
exceptions remain recorded with the authenticated reviewer, original hold flags,
exact request and attempt ID.
Ordinary Save, automatic workers and MCP use the same financial year + JC +
S.No identity rule when those references uniquely resolve an FMS item. Original
Tally labels remain in the source/audit. Multiple FMS matches remain held, and
quantity limits, duplicate prevention and ERP readback verification still apply.

Manual approval and ERP completion have separate statuses. A rejected request
remains **Manually approved — ERP rejected**; an uncertain request remains
**Manually approved — ERP confirmation pending**. Only verified ERP readback
sets POSTED. New manual submissions also verify internal JOB/order mapping and
the dispatched quantity returned by the ERP form's `all-items` balance endpoint.
A transaction with no item mapping is not proof of a JOB quantity update.
A previously submitted request is verified rather than blindly
resent. Request concurrency, authentication and the ERP write switch remain
effective. Delivery financial fields still follow the field contract below.

The original Tally document is retained unchanged. Matching produces an internal candidate containing ERP evidence, including the order quantity. The final outbound request contains the dispatch fields actually sent. ERP readback may also include existing order data and ERP-controlled workflow fields.

Repeated JC/S.No and equal quantities are not alone proof of a duplicate
delivery. Two DNs in the same financial year with different business DN numbers
and different explicit challan numbers are separate delivery candidates. The
same DN, a shared challan, or missing challan evidence retains duplicate review.
Fresh ERP duplicate, allocation and cumulative capacity checks still apply.
An invoice referencing both deliveries must verify both ERP transaction IDs and
their combined item quantity, then post billing with zero effective quantity.

The audit distinguishes the initial `prepared_not_sent` candidate from the final request. A candidate is not evidence that an HTTP request occurred. Multiple preparation/audit events sharing one attempt ID do not establish multiple ERP dispatches. Only fresh transaction readback confirms a completed write.

## Field definitions

| Field | Meaning | Posting rule |
| --- | --- | --- |
| `dispatchQty` | Actual physical quantity for this source item | Send a positive quantity from the document, after any explicitly approved correction. Never substitute order quantity or an amount. |
| `effectiveQty` | Additional quantity counted against the ERP order | For a new physical delivery or direct invoice, equal `dispatchQty`. For verified invoice-only billing of a previously counted delivery, zero. |
| `orderQty` | Quantity already ordered in ERP | Read for matching and capacity checks. Retain internally as evidence; omit from dispatch create requests. Do not create/reset an order as a side effect of posting. |
| `rate` | Invoice price per unit | Read from the invoice. Do not populate from a DN, job card or order price. A genuine printed zero is preserved. |
| `jobValue` | Invoice item value excluding GST, including only verified allocated charges | Send the printed invoice amount. Allocate it once across quantity splits with exact currency rounding. If only a valid invoice rate/quantity is available, derive their decimal product; do not invent a zero. |
| DN financial fields | Rate, amount, job value, taxable value and taxes | Leave unset for an uninvoiced DN/challan, even if that document prints values. An invoice supplies billing later. |
| `challanNo` | Physical dispatch/document reference used as the ERP transaction key | Use the printed dispatch document number where available. Preserve `2030` as `2030`. A missing reference must not become numeric zero. A business DN such as `POPL/1443/26-27` is separate from a numeric dispatch document reference. |
| `invoiceNo`, `dnNo`, `linkedDnNos` | Invoice identity, delivery identity and explicit linked deliveries | Preserve their separate meanings. A DN is not a prerequisite delivery for itself. |
| `challanStatus` | ERP challan workflow state | Preserve the returned state. An application result of POSTED does not prove the ERP state is Mapped or Received. The integration does not fabricate mapping/receipt confirmations. |
| `createdBy` and provenance | Who initiated the action and how it ran | Request an OCR-labelled creator and an attempt trace in ERP remarks. Retain mode, authenticated actor ID/display name when available, time, source document, line and attempt ID in the application audit. |

A billing-only update to an existing DN must not add another physical dispatch. A single linked invoice updates the same immutable ERP transaction ID. Any historical correction must separately verify that ID, its current values, source identity and allocation; it must not POST a replacement transaction.

## When effective quantity can be zero

### Multiple charge lines for one invoice item

The received-voucher queue's existing `automaticInvoiceBilling` policy now
prepares direct invoices with charges as well as linked-DN invoices. It does not
enable the policy, deploy changes, or rewrite historical ERP transactions.
An ordinary direct invoice without charge lines keeps its existing behavior.

For printing 4,050 at 0.38 (1,539), graining 4,050 at 0.14 (567), and 8 bundles
at 6 (48), the physical item remains 4,050 and its invoice job value is 2,154,
excluding GST and round-off. Service and packing quantities remain source
evidence and cannot create separate physical dispatches. Recognized charge names
and explicitly classified charge rows use this allocation; unknown service names
are not automatically merged based on matching quantities.

Automatic allocation requires exactly one compatible physical item in the same voucher.
Written JOB, serial and lot references must match that item, and an existing
explicit charge-to-item link must agree. An unreferenced charge can attach only
when a single item is eligible. Ambiguous allocations stay held. Each item's
allocated charges are stored separately and their amounts are included once.
Direct invoices count their physical quantity; linked invoices still require
the existing delivery verification and add no second physical quantity.

Single-entry review also prepares this charge allocation independently of the
automatic billing policy. **Check item & charges** evaluates without posting and
shows the combined job value. **Save & check** and **Approve & submit** use the
normal verified writer for prepared invoice billing, including linked-DN checks.
Charge rows cannot be submitted independently. Version checks apply before
preparation; only preparation's own version change is carried into the save.
Other physical items in the voucher are not approved by this row action.

Classified `charge_only` rows stay available in the original invoice source and
operations breakdown but are excluded from the main Entries list for every status,
pending review filters, review navigation, daily pending states
and processing progress. Register/MCP pending counts exclude them as well.
Their original quantities and amounts remain available for invoice allocation;
no source or ERP records are deleted or marked posted merely to hide charges.

### Reviewing and splitting service charges

Open a main invoice item in **Dispatch → Entries** and choose
**Quantity once + operations billing**. The panel shows each main item's goods
quantity, its printing value, all service charge amounts, and combined billing
excluding GST. Plate/exposing, graining, bundle and other explicitly named
service charges add zero physical quantity. Plain physical PLATE/CTP products
are not classified as a service merely because they are plates.

One eligible item receives its charge values automatically. With multiple JOBs,
enter each charge's amount against its intended item, splitting common charges
when required. Every printed charge must be allocated in full, to distinct items
from the same invoice. Printed JOB, S.No and lot restrictions remain binding.
Amounts are checked with integer currency units; equal source quantities and
row order never supply allocation evidence.

For an unfamiliar additional operation, uncheck **Count goods quantity** for
that line and allocate its printed value to the actual goods item. The source
quantity is retained as evidence but contributes zero additional dispatch.
Known named services cannot be promoted to physical goods. Every line's role
and every charge's complete value are reviewed in the same atomic save. A
different printed JOB/S.No cannot be silently merged into the main item.

Before any ERP write, a custom operation can also be restored to goods by
checking its quantity role again. Save remains available when no service lines
remain; the previous charge allocation is cleared and each goods item retains
only its own printed value. Standalone physical CARTON products remain goods.
If billing saves successfully but refreshing the entry fails, the UI reports
the saved setup and asks for a reload rather than reporting the save as failed.

**Save quantity-once billing** persists an audited local setup through
`POST /api/dispatch/lines/:id/operations`. It does not post, approve or update an
ERP transaction. Original source quantities and amounts stay intact. The
invoice lease, whole-voucher source token, per-item versions and database
transaction prevent partial or stale saves. Saved source/target fingerprints
invalidate allocations when a charge or target item changes. Posted, partial
and uncertain invoice writes require existing-entry reconciliation instead.
ERP save still requires the normal delivery, duplicate and capacity checks.

Vee Pee bill 2796 has 1,350 goods and value 1,920.00: printing 513.00, graining
189.00, four plates/exposing 1,200.00, and three bundles 18.00. Bill 2793 has
5,000 and 4,000 goods, with invoice value 4,806.00. Allocating graining 700.00
and 560.00 to their respective items, and explicitly splitting bundle value
126.00 as 70.00 and 56.00, produces item values 2,670.00 and 2,136.00 while
physical quantity remains 9,000. That split is an example for review, not an
automatically inferred or saved live allocation.

For a delivery of 1,080 units, both `dispatchQty` and `effectiveQty` are 1,080. When an invoice later bills an already counted delivery, its additional effective quantity is zero. That zero is intentional and must not be changed by a blanket repair.

For the existing single-DN invoice attachment path, the physical ERP row keeps its previously counted quantity; a primary-key billing update attaches the invoice. No additional quantity is dispatched. Multiple-DN invoice-only allocations retain zero additional effective quantity after exact delivery verification.

An uninvoiced DN with blank monetary values is valid. A new physical dispatch with zero/mismatched effective quantity is not a verified completion.

## Video example: invoice 2656/2026-27

The video shows transaction **3717**, JOB **833**, S.No **1807**, dispatch order **1600**, challan **2030**. The displayed posting time is **28 November 2026, 4:06 pm IST**; the invoice is dated 24 November.

| Field | Source/expected | Live ERP readback at audit |
| --- | --- | --- |
| Dispatch quantity | 1,080 | 1,080 |
| Effective quantity | 1,080 for this direct physical invoice | 1,080 |
| Rate | ₹48 | ₹48 |
| Invoice item value | ₹51,840 | **₹0** |
| Order quantity | 30,000 already in ERP; not an outbound dispatch update | 30,000 |
| Challan | 2030 | 2030 |
| ERP challan workflow | Must be established by ERP workflow evidence | Unmapped |
| ERP creator | Posting identity should be retained | Blank |

The saved outbound payload included quantity and rate but omitted `jobValue`. ERP returned zero, and the old success check did not require the printed invoice value to match. This was an integration defect; it is not a valid conversion of money into quantity. The three quantities/values must remain separate.

The old request also included `orderQty`, even though the ERP already had it. The corrected final request omits that master field. ERP responses may continue to display the existing order quantity.

The application audit records this example as user-initiated (`actor.type = user`), despite the ERP creator being blank. Automatic matching inside a user-initiated save is distinct from an unattended worker. The updated activity view shows the recorded actor; unknown historical actors are labelled “Not recorded”, not guessed.

## Verification and attribution

New create requests reject zero/invalid physical quantities and explicit zero/mismatched effective quantities. If an older prepared physical payload omitted effective quantity, the final writer explicitly supplies the positive dispatch quantity rather than relying on an ERP default.

Readback compares dispatch quantity, effective quantity, supplied invoice rate/value, document references, buyer and date. A zero-value or zero-effective ERP response cannot be marked successful merely because the challan/job/product match. Uncertain writes remain locked for verification; they are not resent to repair a mismatch.

Capacity checks also refuse new postings when the existing physical ledger for the selected order/FMS item has a missing, zero or mismatched effective quantity. An explicit approval for a new excess quantity does not correct a corrupt historical balance. The historical transaction needs reconciliation first; verified invoice-only zero entries are excluded from physical consumption.

New requests carry `createdBy` such as `OCR manual | Reviewer A`, `OCR automatic | <actor>`, `OCR MCP | <actor>`, or `OCR Claude fallback | <authorising actor>`. Remarks contain an OCR attempt ID, mode, actor and timestamp. This is an audit trail, not a cryptographic document signature. The definitive application record is `postingProvenance`; whether ERP retains or overrides its `createdBy`/remarks must be checked on ERP readback before claiming ERP-side attribution is present.

MCP clients can call `dispatch_get_posting_contract` to read these definitions and `dispatch_get_entry` to inspect saved posting provenance after deployment/tool refresh.

## Historical reconciliation remains required

The read-only audit found 188 distinct ERP IDs in this app's POSTED audit records. The ERP register returned 186 of those IDs; IDs 3523 and 3404 were not returned and need individual investigation. This does not establish that those goods were not dispatched.

Among the 186 returned rows:

- 93 physical rows have zero effective quantity despite a positive dispatch quantity.
- No returned physical row in this scan had zero dispatch quantity. The reported quantity defect here is zero **effective** quantity.
- 102 invoices have zero/missing job value. These are review candidates; each must be checked against its source before correction. A genuine zero invoice is not automatically an error.
- 184 rows retain ERP challan status Unmapped. That count is not a claim that 184 dispatches failed.

Evidence and the exact scope are in [the read-only audit](../reports/video-dispatch-audit-2026-11-30/findings.md). No ERP transaction, order or historical audit record was rewritten by this investigation. The historical example 3717 still needs a verified value correction on its existing ID. Deployment/reloading is separate from preparing these code fixes.
