# Dispatch automatic worker resume

The enabled historical queue had stopped at 12 of 863 vouchers, with no update
since 19:36 IST. The existing post-response worker runs only when activation,
ingestion or maintenance requests arrive; no resident continuation existed and
the local cron credential was not configured.

Added a resident Node worker through `src/instrumentation.js`. It starts after
five seconds and schedules another batch thirty seconds after completion or
failure. Its own batches do not overlap. Vercel and production builds skip the
timer; the existing authenticated external scheduler remains the serverless
path. Existing saved policy, generation, company, write switches, voucher
claims and verification requirements still govern posting.

Restarted the local development server with the change. Read-only verification
at 20:12 IST confirmed the original historical run advanced to 16 of 863,
52 held item lines and 3 processing errors. Newly posted remains zero. The
server was left running to continue the queue.

Inspected held voucher POPL/19/26-27 after re-evaluation. Its source quantity is
410 for JOB 2171, challan 11002. Two ERP orders are returned (IDs 5 and 43),
both completed with pending quantity zero and different product titles. A
reliable order selection and quantity reconciliation are required; no guessed
override or excess-quantity authorization was applied. Missing challans,
duplicate identity conflicts, date conflicts and unverified delivery notes also
remain review holds. Recent ERP lookup timeouts are recorded as errors and
remain eligible for the existing automatic re-evaluation cooldown.

Validation: 1,218 automated tests passed, four skipped, zero failed. Targeted
worker/authorization/posting tests, ESLint, production webpack build and
`git diff --check` passed. The first sandboxed full test attempt could not bind
HTTP fixture sockets; the complete rerun with socket access passed.

This activates the local server fix. No hosted deployment or external
scheduler configuration was performed.
