# Monthly customer summary

Open **Dispatch → Monthly summary** (`/dispatch/monthly-summary`). The report defaults to last month using the Indian calendar. Selecting a month fills its first and last dates and loads the report automatically. Dates can also be adjusted for a custom period of up to one year.

The overview lists every customer with invoices or delivery notes in the selected period. Select a customer to see a statement containing:

1. Serial number within the statement.
2. Document date.
3. Document number.
4. Document description.
5. Document type: Invoice or Delivery note.
6. Customer email, read from ERP customer records. Multiple addresses are comma separated, with duplicates removed.

Emails also appear in the customer overview, both CSV downloads and copied summaries. ERP lookups use the existing authenticated customer/alias endpoint, with up to four concurrent reads and a 20-second lookup budget. Missing emails, customers absent from ERP, and temporarily unavailable lookups are labelled separately on screen; CSV cells remain blank when no address was retrieved. Refresh the summary to retry unavailable lookups. Source document grouping and customer names are unchanged.

There is one row per document, with distinct main-item descriptions combined. Printing/plate/binding cost rows do not create extra document entries. Service-only invoices are retained once, using their available service descriptions. An invoice and its delivery note remain separate documents. Documents with job cards/serials are included alongside those without them; ERP posting status does not restrict the report.

Each company/customer combination has a separate statement. Customers are identified by the imported name; aliases are not automatically merged. Documents without a customer name can be reviewed internally but cannot be shared through the customer buttons until their source name is corrected.

Available actions:

- **Download all customers CSV**: complete selected period, with company/customer columns for internal reconciliation.
- **Download customer CSV**: only the selected customer's documents.
- **Copy customer summary**: customer-specific reconciliation message and document list for pasting into your preferred communication channel.
- **Print / Save PDF**: printable customer statement with the reconciliation message. Choose Save as PDF in the browser's print dialog.

No email, WhatsApp message, scheduled task, or ERP entry is created. Staff review and send the generated statements themselves.

## Data and access

`GET /api/dispatch/monthly-summary?month=2026-11` returns the grouped JSON report. `from=YYYY-MM-DD&to=YYYY-MM-DD` may instead specify both inclusive bounds. Requests require the existing OTP session and dispatch workspace access; the external missing-reference report API key does not grant access to this endpoint.

Only imported documents are available. Sync the chosen period before sending statements. Cancelled, removed, and optional source documents are excluded. The report refuses more than 50,000 source lines instead of returning an incomplete statement. Source rows and ERP records are never modified.

## Verification

Unit and UI checks cover month selection, leap years and January rollover, customer/company separation, multi-item and charge grouping, complete-reference inclusion, service-only invoices, CSV formula protection, and permission/size guards. The production build passed.

Authenticated local HTTP verification against the real November 2026 imports returned 53 customer statements and 441 documents (297 invoices, 144 delivery notes). An independent database document count matched. The page displayed the expected month and dates, and the API rejected the external bearer key without an OTP session. Counts reflect the data available at verification time.

Deployed to production as `dpl_9mVC2rwiB54kPWdHgMnmP7ZDhMrZ`. Live page and authenticated API checks returned 200, with the same 53 customers and 441 documents and no duplicate document IDs within a customer statement. Unauthenticated requests and requests using only the external report API key returned 401. The full regression suite passed: 2,154 passed, 5 skipped, 0 failed.
