# Invoice mapping to delivery-note transactions

The DN → Invoice Mapping view reads each delivery transaction's `invoice_no`.
Saving `linkedDnNos` on an invoice and changing the DN's `challan_status` does
not establish that mapping.

When a source invoice has no DN reference, automatic source linking requires a unique invoice/DN pair with the same company, buyer, challan, JC, S.No, positive quantity, complete description and unit. The invoice must be dated on or within seven days after the delivery. Ambiguous pairs and attempted/recorded rows are excluded. Derived links retain source fingerprints and member snapshots; changed evidence or cleared links block posting. The normal live ERP allocation and ownership checks still run before billing, with zero additional physical quantity.

For a new `Only for Invoice` transaction, the application verifies the linked
deliveries against fresh ERP transactions and includes their database IDs as
optional `linkedDnIds`. IDs are allocated to the exact invoice item, with
quantity, identity and existing invoice ownership checks. Challan/DN numbers
remain document references in `linkedDnNos`; they are never used as database IDs.
Invoice-only billing keeps `effectiveQty: "0"`. This change does not set or
redefine `challanStatus`.

A recorded DN can contain products billed on separate invoices. A partial-product invoice uses the invoice-only writer rather than the whole-DN paired writer. Only matching product transaction IDs are attached; unrelated products retain their existing invoice ownership. Fresh evidence for the other recorded DN products is retained for shared-challan duplicate checks.

The external ERP POST handler at `/api/dispatch-service/transactions` must
support the optional `linkedDnIds` field and write `invoiceNo` onto those DN
rows. That handler is not in this repository. Requests omitting the field retain
their existing meaning. The application also forwards the field in legacy batch
mode; support for the field in that external endpoint must be confirmed before
relying on its DN mapping side effects. Successful invoice posting alone does
not prove that the DN rows were mapped.

For older invoices, the API client supports the existing primary-key PATCH:

```json
{
  "invoiceNo": "1921/2026-27",
  "linkedDnNos": "DN-123,DN-124",
  "linkedDnIds": [456, 457]
}
```

Send this to `/api/dispatch-service/transactions/{invoiceTransactionId}` only
after confirming the invoice transaction and each delivery transaction by
immutable ID, buyer, job/item, document references and invoiced quantity. Check
that no DN belongs to a different invoice. Read each affected DN back afterward
and verify `invoiceNo`; do not infer mapping from `challanStatus`. Use PATCH on
the existing invoice, without creating another physical dispatch. No historical
records are automatically repatched by this application change.
