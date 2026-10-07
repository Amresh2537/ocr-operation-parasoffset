# Resumed work — 3 October 2026

STEP 0 completed before editing code. Starting tree: 26 tracked modified files plus untracked learned-rule/report helpers, components, tests and prior-session evidence. Existing work was preserved; no commit/reset was performed. `.env.local` was not edited or printed.

| Starting item | Verified state before changes |
| --- | --- |
| Mode badge | Header TRIAL/LIVE badge and individual trial-save notice already present; bulk notice missing |
| Learned rules | Four types, scoped storage, list/edit/disable/delete and supplied-JSON suggestions present; generic queue refresh, party preselection and repeat-confirmation behavior incomplete |
| Warning cleanup | Document warnings at file level, row uncertainties separate, options deduplicated by ERP ID; regressions passed |
| Hard stops | Missing PDF Job No and quantity above fresh ERP pending blocked saves; same JC/operation/qty duplicates ignore date/machine |
| Save Report | Screen, counts, filters and CSV present; trial counted as Saved and missing history shown as dashes |
| Post-press | Prior report said skipped; actual read-only preflight confirmed old 49 rows, including guessed FITTING and the approved 3 protected records |
| Baseline checks | 194 tests: 192 passed, 0 failed, 2 optional skipped. Lint/build/diff checks passed. Initial sandbox localhost EPERM failures resolved with permitted rerun |

Completed changes and regression evidence:

- Mode: header and individual/bulk trial notice, unknown mode blocks bulk save. Badge/control regression passed.
- Learned rules: four types in `learned_rules`, group/party scope, original PDF text, ERP target, source file and confirmer/time. One distinct row confirmation suggests; three trust. Repeated review of the same row cannot inflate count. Changed targets reset confirmation evidence; concurrent confirmations use revision checks. Administrative edits require new confirmations. Disabled rules remain disabled during review.
- Fresh rules apply to the queue for new and existing PDFs; deleted/disabled rules cannot leave stale preselection. Party and job-card suggestions participate in review lookup; operation and machine suggestions are preselected and labelled. Server availability/validation reads fresh scoped aliases. Old learned aliases without party scope are excluded from automatic matching. Rule suggestions require individual review. Unknown group/party fails closed.
- Warning cleanup verified: document warnings appear once per file in a collapsible block; source row cautions use row uncertainties. Repeated ERP IDs are removed while distinct operation IDs remain selectable.
- Save Report: overall/per-file counts, file/status/mode/date filters, CSV, completion references, saver/time and mode. ERP Saved and Trial saved are separate counts. Missing ERP completion evidence produces Needs Verify. Missing history/mode is labelled unverified; dates use Asia/Kolkata. CSV escapes formula-like text.
- Post-press: source-specific import avoids reimporting printing/binding. Transactional replacement retains the three protected records byte-for-byte, including legacy section metadata. Coverage uses the approved exact page/source-row/quantity manifest for protected rows without modifying their stored fields.
- Hard-stop regressions: scoped rules cannot bypass fresh pending quantity, missing PDF Job No, duplicate protection or missing operation/reviewer confirmation. Uncertain writes remain Needs Verify; Saved requires unique ERP readback. ERP behavior was mocked; no actual ERP POST was performed.

Actual Mongo evidence:

| Source | Rows | Pages | Source link |
| --- | ---: | ---: | --- |
| printing (6).pdf | 45 | 8 | verified |
| post press (2).pdf | 49 | 10 | verified |
| binding (4).pdf | 41 | 7 | verified |

Pages are reviewer-confirmed; independent PDF measurement is unverified.

Post-press: 46 replacements, 3 preserved, 49 total; missing/extra locations both zero. Protected page 3 Table Row 4 qty 1615, page 8 Day Row 2 qty 3960, and page 8 Night Row 5 qty 1530 retain all fields. Printing/binding rows unchanged. Page 2 Row 1 remains operation missing (`processType: null`); choose its ERP operation in individual review.

Private export verified before replacement: `backups/post-press-before-1790995195704.ejson` (0600, gitignored). Mongo transaction backup readback: 49 rows. An earlier attempted transaction failed on legacy section coverage and rolled back; read-only preflight confirmed the original data before the corrected replacement. No partial replacement was accepted.

Evidence: [import/readback](post-press-import-report.json), [final source inventory](post-press-preflight-report.json). Migration checked `.env.local` hash unchanged. AI extractions: 0; live ERP writes: 0. Drive/PDF preview/OAuth implementation was not changed.

Final checks: 205 tests, 203 passed, 0 failed, 2 optional skipped; lint passed; `npx next build --webpack` passed; `git diff --check` passed. Regressions include rule scope/CRUD/concurrent counting, badge, hard stops, warning separation, report filters/history, source-only import, protected legacy sections, rollback and readback guards.

Unverified:

- Authenticated browser interaction/layout and actual CSV download through the browser.
- Actual learned-rule CRUD/confirmations across authenticated browser + configured Mongo (store/API behavior tested with mocks).
- Actual ERP POST/readback, complete external duplicate history, saved attribution and live latency.
- Independent source PDF page/content measurement; Drive/OAuth/preview behavior was outside scope.
- Optional slow-mock latency and separate Mongo save-attempt integration tests were skipped. Actual import/backup/source readbacks above were performed on configured Mongo.

Client/ERP-dependent defaults retained: qty above pending BLOCK; missing PDF Job No BLOCK; duplicates across different days BLOCK. Client must decide any policy change. User controls the exact `PDF_ERP_WRITE_MODE=live` switch. Missing operations still need reviewer selection; no guess was added.
