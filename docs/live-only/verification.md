# Live-only PDF ERP save — 2026-10-03

Implemented:
- Only an explicit PDF_ERP_WRITE_MODE=live enables single and bulk saves. Missing, trial, dry-run and unknown values block before save I/O with "Live mode off - .env.local check karo".
- Trial/dry-run save branches removed. Historical trial_completions remain untouched.
- Historical TRIAL_SAVED rows expose Re-review for live. This authenticated, atomic action changes them to PENDING_REVIEW, resets old approval/warning/readiness state, preserves trialCompletionId and archives the original trial snapshot in trialSaveHistory. Fresh individual approval is required before normal live/bulk save.
- Trial records are excluded from review/save duplicate checks. Live ERP completions and saved/live attempted rows still block duplicates on JC + operation + quantity. MATCHED queue rows still prevent duplicate approvals. Uncertain/rejected ERP attempts remain protected from resending.
- On application database initialization, a partial live submission-key unique index is created before removing the legacy sparse submissionKey_1 unique index. This removes historical trial reservations without deleting data or weakening live concurrency protection.
- Save Report/CSV retains historical trial saves as separate mode=trial records through re-review and live save. New attempted/successful saves are mode=live. Missing evidence is unverified.

Tested:
- npm test: 219 tests, 217 passed, 0 failed, 2 optional tests skipped (slow timing and durable Mongo integration).
- npm run lint: passed.
- npx next build --webpack: passed; new re-review-live route compiled.
- git diff --check: passed.
- Tests use injected mock ERP/auth/database services; local mock server tests require execution outside the filesystem sandbox.
- Post press page 3 quantity 1615, page 8 Day Row 2 quantity 3960, and page 8 Night Row 5 quantity 1530 are covered as mock trial rows for unlock, history retention and rejection from bulk save before approval.
- Mock fresh individual approval followed by bulk live save passes. Historical trial duplicate keys are ignored. Live duplicate blocking, missing Job No, quantity above pending, fresh save-time warning confirmation and readback identity checks pass. Uncertain writes stay Needs Verify with resend blocked.

Unverified:
- Actual database identity/state of the three requested rows and actual UI rendering. No production rows were unlocked during this code/mock task.
- Real Mongo index migration and durable persistence (integration test skipped).
- Real ERP auth, live write and readback. No live ERP write was performed.

Manual use:
1. Set PDF_ERP_WRITE_MODE=live in .env.local yourself and restart the app server.
2. Sign in to ERP. Find the three historical rows under Review required / All readiness.
3. For each, click Re-review for live, then Review, verify source/mapping/Job No/quantity, and approve again.
4. Use Save to ERP or Save all approved. Confirm any fresh save-time warnings. Saved in ERP requires successful readback; Needs Verify requires Verify ERP, never a resend.

.env.local, AI/OpenAI extraction, Drive/PDF preview and OAuth were not changed or invoked for this task. Existing unrelated workspace changes were retained.
