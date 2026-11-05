# By group: unfinished first, completed visible

The user's clarified order is all unfinished groups first, sorted by latest PDF, followed by completed groups which remain visible. Saving groups are unfinished and follow the same date order; they have no separate priority. Physical page/row order remains the tie-breaker inside each PDF.

The shared server/client comparator now applies that ordering. Both paginated and full group-list API responses retain verified completed groups instead of filtering them out. Client page merging keeps those groups as well. The completed list item shows its saved-row count and a Completed label. Selecting it displays verified completion references and a link to full saved history. Editable pending rows are suppressed for a completed group even if an earlier detail request returns stale pending data; save/review controls remain ineligible.

Initial pagination can move the default selection from an initially loaded completed group to newly arrived unfinished work. A manually selected completed group stays selected. When a pending group finishes, the existing adjacent-pending selection behavior remains; when no unfinished work remains, the completed selection stays available.

Scroll anchoring preserves a scrolled viewer's position while pages refresh. If the visible group has just completed and moves into the lower section, the viewport does not follow it to the bottom. A viewer already at the top continues to see the newest unfinished items arriving above. Existing list retention, cancellation and stale-response checks remain in place.

No ERP-posting logic, source parsing, AI mapping or approval rules were changed. Group-list responses reuse the rows already read for each page; this change adds no full-workspace scan.

Validation covers pending/completed date priority, saving groups retaining their date order, completed-group API results, read-only saved history, stale detail suppression, adjacent selection after save, paging retention and scroll geometry. Targeted tests: 57 passed. Full suite: 1,048 tests, 1,044 passed, zero failed, four skipped. Production build and targeted lint passed. Changes have not been deployed by the assistant.
