# Entries PDF and CSV downloads

Open **Dispatch → Entries**, select clients and a document-date period, then
choose **Download PDF** or **Download CSV**. Both formats include every matching
page using the same client, date, search, status, attention and Missing JC only
filters as Entries. The **Financial year** toggle beside the download buttons
selects **2025–26** (1 April 2025–31 March 2026) or **2026–27** (1 April
2026–31 March 2027). The default is 2026–27. Changing year resets dates,
pagination and the selected item, and selects pending work while preserving
client selections. Buyer options and register analytics use that same year.
The PDF title/filter context and both attachment filenames identify the year;
CSV retains the requested nine columns. Optional date filters narrow the
selected year and cannot widen it. Clear filters restores 2026–27.

The default unchecked **Show Successful Entries** excludes completed rows, as
it does in the register. Historical exports include only data already imported
into Entries; selecting a year does not fetch or import older ERP/Tally data.
Existing API callers without `fy` retain the original April 2026 lower boundary.
Daily progress and automation scopes are unchanged. Editing, correction and
Save & check remain in Entries.

Both exports use these columns in this exact order:

Client name, Doc date, Doc number, Doc qty, Doc type, Item name, Description,
Qty, Value.

Each row represents an item. Description includes the complete saved text.
Qty and Value use saved item corrections when present; Value is the actual
saved/source amount, with unavailable values blank and zero values preserved.
The export never invents a value from rate times quantity. Client name is the
imported client used by the Entries filter.

Doc qty is the quantity of all current physical items in the same company and
document, including siblings outside the current item/status filters. It
repeats on each item row and must not be summed down the export. Totals keep
different units separate and use decimal aggregation. Charge/accounting-only
rows do not contribute. Unknown quantities, inconsistent source versions,
removed source rows or absent document identities leave the total blank.
Invoice and delivery-note quantities can overlap.

Totals are loaded once per distinct company/document in batches of up to 500,
using simple collation and the existing company/GUID index. They are not
correlated lookups under the register's natural-sort collation. All current
physical siblings remain included regardless of register row/status filters.

PDFs use landscape A4, a summary and filter context, repeated table headers,
page numbers, embedded English/Hindi fonts and continuation pages for long
descriptions. CSVs are UTF-8 with a BOM for Excel, preserve multiline text,
escape quotes and guard spreadsheet formulas.

`POST /api/dispatch/export` accepts `{ "filters": "...", "format": "pdf" }`
or `"csv"`. Authentication and dispatch access are required. Page numbers are
ignored; other register filters are retained. PDF supports up to 5,000 matching
items; CSV supports up to 50,000. Larger selections return a readable error
instead of a partial file. Limits are checked before loading document totals.
Each Mongo query has an 8-second execution budget, within the interactive
pool's 15-second socket timeout, and the complete operation a 90-second
deadline. Exports use a separate single-query queue so they do not consume the
three interactive read slots. Downloads are noncached and
generated locally without sending source data to a PDF service.

This is a read-only export of imported Entries and saved corrections. It does
not perform fresh ERP reconciliation, update ERP, post entries or apply bulk
edits. The redundant Missing JOB / JC and Missing entries report navigation
screens have been consolidated into Entries. Old `/dispatch/missing-job`
links redirect to Entries with **Missing JC only** enabled; old
`/dispatch/missing-entries` links redirect to Entries. Legacy report APIs remain
available for compatibility.
