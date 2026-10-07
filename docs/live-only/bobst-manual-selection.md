# Bobst manual machine selection — 2026-10-03

Cause: the authenticated review route allowed manualMachineCorrection only during approval, then stripped this transient flag before storing the row. Save-time canonical validation therefore required an alias again. An alias could be absent if learning failed or if group/party scope was unavailable.

Fix: successful individual review now stores machineSelectionReview with PDF machine name, ERP ID, reviewer, source verification note and timestamp. Save-time assessment uses this evidence only while the row remains reviewed and its normalized PDF machine name and selected ERP ID still match. Old transient booleans are not accepted as save-time overrides. Unknown/removed ERP machine IDs and all other validation still block. Trial re-review clears old machine confirmation along with old approval. Existing rows must be reviewed and approved again to acquire evidence.

Scoped learning already records machine_alias via confirmReviewerCorrections. Regression executes the actual review, scoped learning, canonical validation and save functions with injected I/O: Bobst → #11 creates group=post-press, party=example, confirmationCount=1, status=suggested. Missing group/party cannot create a global rule. This row's manual approval remains valid when its learned rule is absent.

Read-only ERP inventory verified:
- GET /api/schedule/machines, 2026-10-03T14:23:01.195Z (19:53:01 IST).
- Case-insensitive Bobst name matches: 1.
- #11 — BOBST DIE CUTTING.
- Plain Bobst is a similarity-only match (medium confidence in the matcher), without a unique verified ID alias. The failure does not imply multiple Bobst machines exist.

Tested:
- npm test: 226 total, 224 passed, 0 failed, 2 optional tests skipped.
- npm run lint: passed.
- npx next build --webpack: passed.
- git diff --check: passed.
- Bobst caution acceptance, persisted override, scoped first suggested confirmation, no-party scope, absent learning, stale machine name/ID, invalid evidence, old transient boolean rejection, pending quantity hard stop and missing Job No are covered.
- Existing duplicate, save-time warning confirmation, uncertain-write and readback regression coverage passed.

Unverified:
- Actual affected row's stored approval and learned rule, browser interaction, production persistence and real ERP write/readback.
- Durable Mongo integration and optional delayed timing test were skipped.

No live ERP write or production database mutation was performed. .env.local was read for the authorized machine inventory GET and was not edited. No API key/token was printed.
