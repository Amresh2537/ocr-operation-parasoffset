# Missing invoices and delivery notes

Open **Dispatch → Missing entries report** (`/dispatch/missing-entries`). Search
and check one or more buyers, or leave the selection empty for all buyers.
“Select all matches” selects every search match across buyer pages. Choose
inclusive document dates and invoices, delivery notes, or both. Click **Show list**.

**With details** starts unchecked. The CSV download opens in Excel and includes
every matching document across all result pages. Summary exports contain one
row per document. Detailed exports contain every item in a pending document,
including entered items and charges as context. Item status identifies what is
still pending. Invoice and delivery-note amounts have separate columns. Invoice
totals repeat per item and are labelled accordingly; do not sum that column.
Unknown values remain blank. Source line IDs, fingerprints and versions support
later correction work; downloading does not submit bulk corrections.

## What the report proves

The report reads imported `dispatch_lines` and saved ERP matching evidence; it
does not make a new live ERP comparison. A checked `READY_TO_POST` line without
conflicting evidence is labelled **Not entered**. Unprocessed lines, read errors,
possible existing ERP entries, rejected entries and reviewer force closures stay
**Check required**. A previous unresolved write or edit stays **Verification
pending**. Documents containing both entered and pending physical items are
**Partially entered**, unless write verification takes priority. Fully entered
documents and charge-only documents are omitted. Source-cancelled, removed,
optional and explicitly absent lines are excluded.

No report result proves the source period is complete. The screen shows the
imported date range for the selection and explains this limit. Last checked is
the oldest pending item check, or blank if any pending item has no valid check.
Download rebuilds the report from the latest stored evidence, so background
processing can change results between preview and download.

There is no April 2026 floor in this report or its buyer selector. Existing
register and automatic-worker date scopes are unchanged. Historical source data
must first be imported using the existing source workflow. The report refuses
selections larger than 50,000 source lines rather than downloading an incomplete
file. Narrow the dates or clients for those selections.

## Historical job references

The **Review items** control opens each pending item in the existing review
workspace. Missing JC and S.No are allowed in the report and are never invented.
Review the existing invoice or linked DN/challan evidence and confirm the exact
JC/S.No. Existing dispatch lookup scopes an old invoice to its own financial
year; it does not limit invoices to the current year. A newer invoice using an
older JC continues to require the existing explicit previous-year confirmation.
Reused job numbers remain distinct through selected immutable ERP item IDs.
Suggestions are exported separately from confirmed mappings. The report does
not automatically map an ambiguous historical invoice or change posting rules.

Exported previous-year confirmations must still match the source line, its
fingerprint, date, JC and S.No. A changed JC never inherits another job's serial.
Pending ERP edits show a verification message even if the original entry was
posted successfully. Invalid check dates do not establish a missing entry.
The screen's **Refresh data** button also refreshes an already opened report,
retaining its client/date filters and page. Invoice/DN filtering happens before
the source-line limit, so unrelated document types do not block the download.

`POST /api/dispatch/missing-report` accepts `from`, `to`, `type`
(`both`, `invoice`, `delivery`), `parties`, `page`, `details` and `download`.
It requires dispatch access and performs database reads only. `download: true`
returns UTF-8 CSV with spreadsheet formula escaping; otherwise it returns a
50-document preview page, full counts and source-date metadata. Large client
selections are carried in the JSON body instead of the URL.
