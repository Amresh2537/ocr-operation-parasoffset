# Missing JOB / JC PDF summary

This endpoint is retained for compatibility. The current UI uses
**Dispatch → Entries → Download PDF / Download CSV** with the nine requested
columns; see [Entries downloads](dispatch-entry-export.md). The old Missing
JOB / JC screen redirects to Entries with **Missing JC only** enabled.

The legacy summary endpoint's behavior is documented below.
The PDF uses the current client, date, search, status and attention filters.
It includes every matching page rather than only the 50 visible items. Changing
the page number does not change the export scope. The endpoint enforces the
Missing JOB / JC filter and uses the same query builder as the screen, including
the current April 2026 register boundary.

The landscape A4 document includes entry/document/client counts, suggestion
counts, source quantities separated by unit, selected filters, generation time,
client, document, date, item, quantity, challan, S.No, unconfirmed JC suggestions
and pending-entry reasons. Source invoice and DN quantities may overlap and are
not an additional-dispatch calculation. Long items continue across pages, with
repeated headers, continuation labels and page numbers. English and Hindi fonts
are embedded locally; the Noto font is distributed with its SIL OFL license.
Characters outside the font's coverage are represented by Unicode code-point
labels rather than silently dropped or rendered as missing-glyph squares.

`POST /api/dispatch/missing-job-summary` accepts `{ "filters": "..." }`, using
the screen's URL-encoded filter string. Authentication and dispatch access are
required. It reads source rows only; it does not evaluate or post ERP entries,
change job references or attach an original invoice PDF. This PDF is a summary
of the queue at export time, not a fresh ERP reconciliation.

The export limit is 5,000 entries (the example 2,756-entry queue fits). Larger
selections return an error asking for a narrower client/date selection; the
server never silently creates a partial PDF. Source queries use an 8-second
execution budget and the separate export queue; reads and rendering are bounded
by a 90-second deadline. The PDF is generated in memory and returned
as an authenticated, noncached attachment. The font assets must be retained in
Next.js output tracing for this route. No source data is sent to a PDF service.
