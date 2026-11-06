# Dispatch section URLs and loading states

Each dispatch section now has a route that can be refreshed, bookmarked and revisited through browser Back/Forward:

| Section | URL |
| --- | --- |
| Daily dashboard | `/dispatch/daily-dashboard` |
| Entries | `/dispatch/entries` |
| Review queue | `/dispatch/review-queue` |
| Sequential gaps | `/dispatch/sequential-gaps` |
| Run history | `/dispatch/run-history` |
| Entry log | `/dispatch/entry-log` |
| Connection settings | `/dispatch/connections` |
| Data fetch history | `/dispatch/fetch-history` |

The legacy `/dispatch` URL redirects to Daily dashboard. A shared authenticated layout keeps the dashboard mounted above the per-section page. The client derives the active section from `usePathname`; native history updates integrate with the installed Next router without restarting the workspace on every menu click. Invalid slugs are rejected. Settings and fetch history remain restricted to administrators on direct navigation as well as in the menu.

The shared loading component uses a spinner and skeleton rows, screen-reader status/busy attributes, and reduced-motion styling. Initial data loading suppresses false “Tally bridge not connected” and empty-history claims. Manual refresh keeps loaded data visible with a compact loading state. Entry/filter requests, daily/gap reports and fetch history show their own loaders. Initial status failure ends the loader, retains an actionable error and enables refresh rather than declaring an empty successful result. Report requests now use the shared bounded request helper and ignore cancelled responses.

Validation: full suite 1,053 tests, 1,049 passed, zero failures, four skipped. Full lint and production build passed. Added route/refresh/Back navigation, invalid slug, admin restriction, initial-loading and failed-loading tests. Existing dispatch review/save/filter regressions pass. A separately started local production server passed HTTP smoke checks, including unauthenticated redirects for all eight direct section URLs and API access protection.

No live ERP write, paid AI call or hosted deployment was performed. Logged-in hosted browser appearance and exact vertical scroll restoration after a full browser refresh were not measured; the implemented refresh guarantee is retaining the selected section through its URL.
