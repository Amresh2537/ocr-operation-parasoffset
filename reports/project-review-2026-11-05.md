# Project review — 5 November 2026

Reviewed recent background processing and group-loading changes, shared request/error handling, workspace permissions, plate matching and extraction, dispatch transport, and existing PDF/plate/dispatch regression coverage. This is a scoped code review and local verification, not a claim that every possible project or hosted infrastructure issue has been eliminated.

## Confirmed issues and fixes

1. **Background results did not enforce revoked workspace permissions.** The status API checked the owner, while its generic URL accepted users with access to any workspace. A user whose PDF grant was removed but retained plate access could still read their earlier PDF extraction result. New receipts record their source workspace; every status poll rechecks current grants as well as owner identity. Disabled users and revoked workspace grants are rejected. Legacy receipts without a recorded workspace are restricted to current administrators because their scope cannot be safely inferred.

2. **Plate matching could bypass its JSON error handler.** The synchronous branch returned an unawaited matching promise from inside try/catch. A later ERP rejection escaped the route's error response. The branch now awaits execution, preserving structured error status, reason and successful match results. Deferred execution remains unchanged.

3. **Non-JSON gateway/login errors lost their HTTP status.** The shared client parsed JSON before checking the response status. HTML 401 responses became SyntaxError exceptions, preventing session-expiry handling; gateway HTML also produced an unhelpful parser error. Malformed responses now retain failure status, use a safe message and never echo upstream HTML. Successful malformed responses are rejected as invalid rather than treated as valid data. Mutations are never replayed.

4. **Dispatch configuration errors leaked a timeout timer.** The transport scheduled its timer before checking required credentials. Missing credentials threw before the timer cleanup block, leaving it active for 25 seconds. Headers/configuration are now validated before scheduling the transport deadline. Response-body deadlines and unknown write-outcome handling remain intact.

## Verification

- Full suite: **1,042 tests; 1,038 passed, zero failed, four skipped**.
- Full ESLint and production webpack build passed.
- Production HTTP smoke passed against a separately started local production server. Extended it to include dispatch status/list and operation-status routes; absent/forged sessions were rejected, along with cross-site OTP attempts.
- Added targeted regressions for all four fixes, current-grant revocation/restoration, disabled accounts, owner isolation and restricted legacy receipts.
- No production database modification, live ERP posting, paid AI request, deployment or copied user session was used.

Changes remain local and require deployment. Authenticated hosted behavior and external-provider/network availability were not verified in this review. Existing legacy background receipts lacking workspace scope may require an administrator to inspect their result; they are not automatically re-executed.
