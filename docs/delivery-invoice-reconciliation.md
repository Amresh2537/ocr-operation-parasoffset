# Count one delivery once across document keys and source views

Matching a physical ERP delivery now runs before production order-capacity checks and before non-job invoice creation. This applies to manual preview/confirmation, normal rechecks, explicit MCP posting, voucher processing and authorized received-data queues. Existing split/multi-DN workflows remain in place.

An exact match requires the buyer, full item identity, production JOB/available serial (or an enforced exact non-job policy), business delivery-note/challan reference, positive equal quantity and compatible units/date/year. Equal quantity/rate by themselves cannot identify a delivery. Printed nonzero rates must agree; an uninvoiced DN's ERP financial zero is a placeholder and supplies no invoice price.

For one verified existing delivery:

* DN first, invoice later: PATCH that physical transaction's invoice number, source billing value/rate, billable flag and invoice type. Do not POST a second transaction or change physical/effective quantity, challan, DN, production allocation or dispatch date.
* Invoice first, DN later: PATCH the missing DN reference only, retaining invoice values and physical quantity.
* Another view/key of the same recorded invoice/DN: mark `ALREADY_RECORDED`; perform no ERP write.
* A different invoice already owning/billing the DN: hold. Legacy zero-quantity invoice-only records are also checked, even when the DN owner field was never saved.

The manual summary displays zero additional physical quantity and binds confirmation to fresh ERP snapshots and rule versions. Readback must prove the exact intended primary-key change and all preserved physical/financial fields before success is reported. Persist the write intent and audit before PATCH. Timeouts, ignored fields and quantity drift remain `VERIFICATION_REQUIRED`; verification only reads the original request and never resends it. A pending delivery claim prevents another voucher from billing the same delivery while the outcome is unknown.

Single-item matching is intentionally conservative. Multiple physical matches, historical double-counted rows, differing quantities/rates/units, conflicting buyers or invoice owners, cross-year ambiguity, source issues and unsupported allocations remain in review. This change prevents additional duplication; it does not silently rewrite historical quantities or financial values. Such corrections require separately verified reconciliation.

The change does not activate a saved guidance rule, authorize report-only posting, enable company-wide automation or post live ERP entries during deployment. Deploy the updated application, activate any required supported non-job rule through authenticated MCP, and recheck/process the affected client using the existing authorized queue.
