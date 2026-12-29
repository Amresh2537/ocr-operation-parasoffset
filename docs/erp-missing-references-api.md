# ERP API: documents missing job card or serial references

`GET /api/erp/dispatch/missing-references`

Returns imported invoice and delivery-note main item lines with missing source references. Printing/plate/binding cost components are not separate report entries. This endpoint only reads this application's stored imports; it does not contact ERP/Tally, sync new documents, or post entries. A zero result does not establish that every source document has been imported.

## Authentication and setup

Set `DISPATCH_REPORT_API_KEY` on the application server to a separate, randomly generated secret of at least 32 characters. For example, generate a value with `openssl rand -hex 32`. Store the same value securely in the ERP's backend configuration and send it as `Authorization: Bearer <key>`. This key grants access to this report across imported companies; it is not an ERP write key. Use HTTPS and keep the key out of URLs and browser code. Configure the environment variable and deploy the application before using the hosted URL.

## Query parameters

| Parameter | Meaning |
| --- | --- |
| `from`, `to` | Inclusive document dates, `YYYY-MM-DD`. Supply both or neither. Previous financial years are supported. |
| `customer` | Exact imported customer name, case insensitive; surrounding input whitespace is ignored. No aliases or partial matches. |
| `companyKey` | Optional exact imported company key; omitted means all imported companies. |
| `type` | `both` (default), `invoice`, or `delivery`. |
| `missing` | `either` (default): job card or serial is missing; `both`: both references are missing on the item. |
| `limit` | Item rows per page, 1–1000; default 100. |
| `cursor` | `next_cursor` from the preceding response. Omit on the first request. |

Supply a date range, a customer name, or both. Combined filters use AND. Unknown and repeated parameters are rejected.

```sh
curl --get 'https://YOUR_APP_HOST/api/erp/dispatch/missing-references' \
  --header "Authorization: Bearer $DISPATCH_REPORT_API_KEY" \
  --data-urlencode 'from=2026-12-01' \
  --data-urlencode 'to=2026-12-31' \
  --data-urlencode 'customer=Example Customer Pvt Ltd' \
  --data-urlencode 'limit=100'
```

For a customer-only lookup, omit `from` and `to`. For a date-only lookup, omit `customer`. Add `missing=both` to return only rows where both flags are `no`.

## Response

```json
{
  "data": [
    {
      "id": "000000000000000000000001",
      "company_key": "example-company",
      "customer_name": "Example Customer Pvt Ltd",
      "document_number": "INV/123/26-27",
      "document_type": "invoice",
      "document_date": "2026-12-15",
      "item_description": "Printed carton",
      "item_quantity": 1000,
      "item_rate": 2.5,
      "item_unit": "Nos",
      "job_card_number_specified": "no",
      "serial_number_specified": "yes"
    }
  ],
  "count": 1,
  "has_more": false,
  "next_cursor": null,
  "generated_at": "2026-12-29T10:00:00.000Z",
  "source": "imported_documents",
  "reference_basis": "source_document",
  "item_scope": "main_items"
}
```

Each row represents one qualifying main item; a multi-item document can repeat its document number. Items containing both references are omitted, even if a different item in the document qualifies. Already posted main items are included, except cancelled, removed, or optional source documents. Removed source lines are excluded.

### Invoice cost breakdowns

Rows classified as `charge_only` or `accounting_only` are excluded before pagination. Exact service labels, such as Printing Rate, Plate Rate, Binding Charges, CTP Charges, Lamination Charges, and packing components, are also excluded for older imports where the role was not recorded. These component rows do not become independent missing-reference entries just because their JOB or serial cells are blank. This affects only the report; source costs and ERP billing records are unchanged.

For example, one Printed Book item plus Printing Rate, Plate Rate, and Binding Charges produces at most **one** report row, for Printed Book. If that main item has both references, none of its blank-reference cost rows creates a report entry. `item_quantity` and `item_rate` remain the main item's printed values: cost quantities and rates with different units are not summed, and an effective combined rate is not invented.

Distinct products and serial numbers remain separate, including two legitimate products sharing a job card. A main job-work line explicitly classified as `main_item_candidate`, physical PLATE/CTP goods, and explicitly identified standalone carton goods are retained. Arbitrary text or matching quantities alone do not prove that a row is a cost component; unclassified ambiguous rows require source classification rather than automatic merging by job card number.

`document_type` is `invoice` or `delivery_note`. Dates use `YYYY-MM-DD`; an unavailable date is `null`. Description falls back to the item name. Quantity and rate are JSON numbers; unavailable or nonnumeric values are `null`, while a supplied zero stays zero. `id` identifies the imported item line and can be used with `company_key` for reconciliation.

Flags describe the imported `jobReference` and `serialReference`, not an inferred ERP match, reviewer correction, or posting status. A job card reference must be a positive integer, optionally prefixed with JOB/JC. Serial references may contain letters, numbers, slashes, and hyphens. Empty values, zero-only values, and placeholders such as `-`, `N/A`, `NONE`, `NULL`, and `NIL` are missing. These flags establish presence, not validity against ERP master data.

For every subsequent page, resend the same filters and limit with `cursor=next_cursor` until `has_more` is false. `count` is the current page's item count, not a total. Results use ascending immutable item ID order. Pagination is a live read, not a frozen snapshot; imports and reference edits during a pull can change results. Periodically repeat the complete filtered pull and reconcile by item ID.

## Status codes

- `200`: results, including an empty `data` array when nothing matches.
- `400`: invalid filters or cursor.
- `401`: missing or incorrect bearer key.
- `503`: API key not configured or report/database temporarily unavailable.
- `504`: report timed out; reduce the date range or limit and retry.

Responses use `Cache-Control: no-store`. Error responses contain an `error` message and never return partial results.

## Verification

Verified on 2026-12-29 using the production build on a temporary localhost server connected to the existing MongoDB database. Read-only HTTP checks passed for date-range filtering, customer-only filtering, both document types, `missing=both`, two pages of results, all eight requested response fields, missing-key rejection, and isolation from neighboring ERP endpoints. No source records or ERP entries were changed. The temporary server was stopped after verification.

The dedicated key is configured locally and in Vercel Production. The main-item filter and scoped authentication are deployed at `https://ocr-operation-parasoffset-livid.vercel.app/api/erp/dispatch/missing-references` (deployment `dpl_62rLgo7WwxfPz7Z7aVorW2dZStXb`).

Production verification passed: valid API key → 200, invalid or missing key → 401, an API key sent to the protected ERP job-card route still requires OTP, and POST to this report is rejected. Ten returned source rows were checked against their stored main-item classification, and a second page of ten items returned without duplicate IDs. The first larger verification request timed out; the subsequent one-row and ten-row production checks succeeded. No invoice or ERP records were changed.
