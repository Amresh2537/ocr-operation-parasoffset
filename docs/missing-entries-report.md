# Missing invoices and delivery notes

The separate report screen has been consolidated into Entries. Use
**Dispatch → Entries → Download PDF / Download CSV** for the requested nine
columns and offline review; see [Entries downloads](dispatch-entry-export.md).
Old screen links redirect to Entries. The fresh ERP report API remains for
compatibility; its original behavior is documented below.

Open **Dispatch → Missing entries report** (`/dispatch/missing-entries`). Search
and check one or more buyers, or leave the selection empty for all buyers.
“Select all matches” selects every search match across buyer pages. Choose
inclusive document dates and invoices, delivery notes, or both. Click **Check ERP
& show list**. Each preview, page change, refresh and download compares the
selection with fresh ERP history; saved processing states alone no longer
determine whether an entry is missing.

**With details** starts unchecked. The CSV download opens in Excel and includes
every matching document across all result pages. Summary exports contain one
row per document. Detailed exports contain every item in a pending document,
including entered items and charges as context. Item status identifies what is
still pending. Invoice and delivery-note amounts have separate columns. Invoice
totals repeat per item and are labelled accordingly; do not sum that column.
Unknown values remain blank. Source line IDs, fingerprints and versions support
later correction work; downloading does not submit bulk corrections.

## What the report proves

The report reads imported `dispatch_lines`, resolves the selected clients'
current ERP aliases and reads their complete available dispatch history across
financial years. Each query uses the existing strict paginated ERP reader; a
failed alias lookup, timeout, malformed/incomplete ledger or changing duplicate
transaction ID fails the report instead of presenting partial absence as fact.
ERP dispatch credentials must support the existing client-alias read endpoint.

**Not entered** means the fresh client history has no corresponding document
reference. JC/S.No may be absent from the source. **Entered** requires a unique
match on document reference, client, compatible date/year, item/code or exact
printed ISBN, positive quantity, available units and nonconflicting values and
references. Ambiguous years, quantities, allocations and company ownership stay
**Check required**. A previous unresolved write/edit stays **Verification
pending**; this report does not settle or resend it. App-recorded entries absent
from current ERP history and reviewer closures require review before bulk entry.

Documents containing both entered and pending physical items are **Partially
entered**, unless write verification takes priority. Fully entered documents
and charge-only documents are omitted. Source-cancelled, removed, optional and
explicitly absent lines are excluded. Charge rows remain **Context only** in
detailed downloads of pending invoices.

No report result proves the source period is complete. The screen shows the
imported date range for the selection and explains this limit. Last checked is
the oldest fresh client comparison among the pending items. The ERP lookup
queries are fresh per request, not a transactional snapshot of every client at
one instant. Download repeats the comparison, so concurrent processing can
change results between preview and download.

There is no April 2026 floor in this report or its buyer selector. Existing
register and automatic-worker date scopes are unchanged. Historical source data
must first be imported using the existing source workflow. The report refuses
selections larger than 50,000 source lines rather than downloading an incomplete
file. Narrow the dates or clients for those selections.
Merged ERP history is bounded to 50,000 rows per client and 100,000 rows per
report, with at most four clients checked concurrently. Individual ERP queries
retain their strict 10,000-row pagination limit. The entire request has a
180-second deadline; the browser waits up to 200 seconds. Exceeded limits fail
closed and do not silently fall back to saved checks.

## Historical job references

The **Review items** control opens each pending item in the existing review
workspace. Missing JC and S.No are allowed in the report and are never invented.
When the source links a unique existing DN/challan with the same client, item
and quantity, its JC/S.No appear in separate **Suggested (unconfirmed)** columns
in the detailed CSV. A recorded invoice can also establish a reference hint
from its exact product and quantity. Conflicting or multiple allocations need
review. Exact printed ISBN evidence can identify a book when the item name is
only a generic category; a generic title alone is insufficient.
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
It requires dispatch access and performs source database and ERP reads only.
It does not change source states, mappings, posting rules, physical quantities
or billing. `download: true`
returns UTF-8 CSV with spreadsheet formula escaping; otherwise it returns a
50-document preview page, full counts, `comparison: "fresh_erp"` and source-date metadata. Large client
selections are carried in the JSON body instead of the URL.
