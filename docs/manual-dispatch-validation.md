# Manual dispatch quantity validation

Every **Save & check** or **Approve & submit** that can write to ERP first opens
a quantity summary. Checking or cancelling the summary never posts to ERP.
The summary shows the source document and ERP item, existing invoice/DN
transactions, document quantity, cumulative physical quantity already saved,
additional physical quantity, resulting dispatched/pending quantities, invoice
amount and the saved client tolerance. Blocked summaries cannot be confirmed.

The server re-reads the entry version, FMS allocation, ledger, item balance and
saved rules. Confirmation is bound to that snapshot. Editing a draft or a
changed ERP balance/rule invalidates the confirmation. Writes sharing an item
are serialized, including invoice-only billing. The write boundary enforces
saved cumulative allowances; a blanket manual quantity approval cannot bypass
those allowances, including on later background retries.

- An invoice matched to an existing DN by explicit reference or unique challan,
  JOB, ERP card/product and equal quantity adds **zero** physical quantity.
- Multiple linked DN quantities must sum exactly to the invoice item quantity;
  missing, conflicting or already-owned deliveries stay blocked.
- A matching source DN which has not been verified in ERP must be processed
  before its invoice can create a physical entry in its place.
- A DN arriving after a standalone physical invoice links to that existing
  transaction. It cannot create another physical delivery.
- A verified existing document is acknowledged without another create request.
- Different quantities, existing duplicate physical records, uncertain prior
  attempts and ledger/balance disagreement require reconciliation.
- DN financial values remain omitted. Invoice values across order splits are
  allocated once, rather than copying the full invoice amount to each split.

The existing grouped-charge and paired invoice allocation workflows remain in
use. For direct invoice-only saves, ERP DN ownership is read back. If the ERP
ignores optional DN IDs, a separately audited, primary-key invoice-link PATCH
updates only that verified DN's invoice number using the authorized service
credential. Physical quantities and DN financial fields must stay unchanged.
Unknown outcomes remain `VERIFICATION_REQUIRED`; verification never resends a
create or mapping request.

Successful saves require both transaction readback and the expected actual ERP
item balance. The application retains the summary, initiating reviewer, write
intent, response and mapping attempts in the saved row/audit. An acknowledgement
alone never proves that the item quantity updated.

API clients using `save_to_erp` must first POST `preview_manual` with the same
version/corrections and `manualApproval: true` to the line endpoint. Confirm the
returned summary and send its `token` as `summaryToken`, using its returned
version. Preview tokens are consistency snapshots, not authorization credentials;
the endpoint still requires a signed-in user and enforces fresh server checks.
Already-completed records remain idempotent and cannot be resent.

These checks cover this application's API, manual UI and write boundary.
Direct entry through the separate ERP application must enforce equivalent
invariants in that application's backend. Deploy the application changes before
relying on the new summary and confirmation flow in the hosted UI.
