# Paras PDF Extraction Desk

Paras PDF Extraction Desk is a Next.js application for turning Paras Offset production-register PDFs into verified ERP completion entries.

The application:

- uses the shared ERP WhatsApp OTP session to select a workspace mode;
- scans one Google Drive PDF or up to 500 PDFs directly inside a Drive folder;
- uses OpenAI Responses or Claude Messages to extract physical production rows and source evidence;
- supports printing, binding, and post-press register formats, including Hindi/English source text;
- compares extracted rows with live Paras Offset ERP Job Cards, operations, and machines;
- requires a human to confirm the final ERP mapping;
- prevents duplicate submissions and unsafe automatic ERP retries; and
- stores extraction, review, ERP-write, verification, and audit data in MongoDB.

## Requirements

- Node.js 24 and npm
- MongoDB Atlas, a replica set, or a sharded cluster (extraction replacement requires transactions)
- An OpenAI or Anthropic API key (or manually supplied extraction JSON)
- Paras Offset ERP service keys
- Google Drive access through one of a shared Google OAuth connection, a Google service account, or a Google Drive API key for public content
- For dispatch sync: a Windows computer with Tally Prime, Node.js LTS, and Tally's HTTP server enabled

## Local setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the environment template:

   ```bash
   cp .env.example .env.local
   ```

3. Configure `.env.local` as described below.

4. Start the development server:

   ```bash
   npm run dev
   ```

5. Open [http://localhost:3000](http://localhost:3000).

## Environment variables

### Required

```dotenv
MONGODB_URI=mongodb+srv://USERNAME:PASSWORD@CLUSTER.mongodb.net/?retryWrites=true&w=majority
ERP_AUTH_SERVICE_KEY=
ERP_SCHEDULE_API_KEY=
```

Configure an AI key in **Connections → AI extraction**, or through environment variables:

```dotenv
AI_PROVIDER=openai
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.6-luna
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=
```

`AI_PROVIDER` accepts `openai` or `anthropic`. The Claude model can be selected from the account's model list after connecting. API keys are separate from ChatGPT/Claude website subscriptions.

Documents automatically checks the selected Drive folder every five minutes while the app is open and signed in. New PDFs enter the shared queue and are processed with the selected AI provider/model. Existing file versions are preserved; subfolders are excluded. Select an AI model in Connections to enable processing. Closing the app stops this browser timer.

After a page exhausts its three retry attempts, **Resume remaining pages · reset retries** allows a manual retry with the currently selected model. It resets the unfinished page's counter and preserves completed pages and stored rows. Automatic processing cannot reset exhausted retries.

Retry actions put failed/partial PDFs back into the shared queue, including while another PDF is extracting. The worker rotates between waiting PDFs after each page. `EXTRACTING → QUEUED` means the completed page was saved and remaining pages are waiting; page counts show progress. Claude tool output is retained for diagnostics, and only validated complete rows can be recovered from malformed output.

ERP administrators can connect/update either provider's key, test access, refresh the full account-visible Models API list, select the active provider/model, and disconnect. Non-PDF models remain visible but disabled; models whose PDF compatibility is unknown are labelled unverified. The test checks key/model-list access only and makes no generation call. Generation capability is established only by an explicitly requested extraction.

Workspace API keys are encrypted in `app_settings` using a domain-specific AES-GCM key derived from `ERP_SESSION_SECRET` (the local session-secret fallback applies in development). Keep that secret stable; rotating it requires reconnecting saved AI keys. Credentials are never returned to the browser. Disconnect removes the saved credential and explicitly blocks environment-key fallback until Connect is chosen; it does not revoke a provider-side key. An in-flight request may finish, but subsequent stages recheck the current connection. No automatic paid retry or provider fallback occurs.

**Token usage** shows per-provider/model totals and the latest 50 requests, including PDF/header stage, filename, status, input/output tokens, cache counters and time. `ai_usage` stores request intent before the provider call and records usage even for incomplete responses. Calls without provider-reported usage remain unknown, not zero. Totals cover calls recorded by this app since tracking was enabled, not historical account usage or the provider balance. Cached/reasoning counters are subsets where applicable and must not be added again to totals.

**Token limit (optional)** in Connections lets an ERP administrator save one shared cumulative input + output budget for both providers, all users, and all PDFs. Blank means unlimited. Budget usage begins when the first limit is saved and never resets when the limit, model, or key changes; usage while subsequently unlimited still counts. It is separate from the historical usage table and has no daily/monthly reset. Increasing the limit adds headroom. A limit cannot be set below used + reserved tokens or enabled while an unlimited call is running.

With a limit, the app counts the full PDF/image/schema input before generation ([OpenAI token counting](https://developers.openai.com/api/docs/guides/token-counting), [Claude token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting)), reserves input + allowed output atomically in MongoDB, and caps generation output to the remaining allowance. Concurrent calls cannot reserve the same tokens. Failed token counting blocks generation. Claude counts are estimates: the app reserves an additional 10% or 256 input tokens, whichever is larger; an absolute provider-side billing ceiling cannot be guaranteed for Claude. If an actual count exceeds the estimate, reported usage is charged in full and subsequent calls stop. Failed/incomplete requests with reported usage count too; missing usage after sending charges the entire reservation. Unreported unlimited calls after budget tracking starts block re-enabling a cumulative limit until their usage is reconciled. An interrupted process keeps its reservation held to avoid unsafe reuse. The budget protects calls made by this app, not other applications using the same API key.

`MONGODB_DB` is optional and defaults to `paras_pdf_extraction`. `OPENAI_MODEL` is optional and defaults to `gpt-5.6-luna`.

ERP values must be pasted without a `Bearer` prefix. `ERP_BASE_URL` is optional and defaults to `https://parasfms.replit.app`.

`ERP_SESSION_SECRET` signs the 30-day browser JWT and protects the short-lived OTP cookie. It is required in production, must be independent from the ERP service keys, and must contain at least 32 characters. Generate one with:

```bash
openssl rand -base64 48
```

For local development only, the application derives a signing key from `ERP_AUTH_SERVICE_KEY` when `ERP_SESSION_SECRET` is omitted. The JWT contains only the verified ERP user ID, phone number, session ID, and timestamps; the upstream ERP login token is not stored in the browser session.

Login accepts an Indian mobile number with or without `91`/`+91` and stores only the canonical `91XXXXXXXXXX` identity. OTP challenges expire after 10 minutes, allow at most five server-recorded verification attempts, and are consumed after successful verification. All application APIs are denied by a central fail-closed session boundary except OTP bootstrap endpoints and the separately authenticated Tally bridge ingestion endpoint.

At least one administrator must be configured:

```dotenv
ERP_ADMIN_PHONES=919876543210,919812345678
ERP_ADMIN_USER_IDS=
```

Phone numbers must include the country code. `ERP_ADMIN_USER_IDS` can be used to allow specific ERP user IDs as administrators.

### Workspace modes

After ERP login, the application shows a server-checked mode selector. **PDF Extraction Desk** is the existing production workflow. **Dispatch Reconciliation** has a separate access gate and is disabled until its Tally bridge and dispatch ERP contracts are configured:

```dotenv
DISPATCH_ENABLED=false
DISPATCH_ADMIN_PHONES=
DISPATCH_ADMIN_USER_IDS=
```

The repository includes the mode boundary, local Tally bridge, authenticated ingestion API, durable source ledger, deterministic line matching, review queue, audit log, watermark tracking, and bridge-health dashboard. Keep the first cutover report-only until the installation-specific Tally voucher names, extraction fields, and deleted-voucher behavior have been verified against live data.

Each sync evaluates Tally lines independently against PrintFlow FMS entries and dispatch orders. The bridge's maintenance call retries unprocessed lines and verifies uncertain writes. Ready lines on a multi-item voucher can post while blocked lines remain in review; known sibling transactions must match the ERP ledger before another line is written under the same challan. Multi-item vouchers use the `POST /api/dispatch/record` batch contract. An uncertain partial write remains locked for verification rather than being resent automatically.

ERP writes require both `DISPATCH_WRITE_ENABLED=true` on the hosted app and **Report-only cutover** disabled in the bridge. Leave writes disabled while checking real Tally XML and sample DNs/invoices. `ERP_DISPATCH_API_KEY` can be omitted when `ERP_AUTH_SERVICE_KEY` has PrintFlow dispatch access; the service-key fallback has been verified for read endpoints. Production write behavior has not been tested by this repository's automated tests.

`DISPATCH_MISSING_JOB_INVOICE_MODE=review` (default) holds an invoice line whose JOB and S.No are both absent, even when its item-code/PO fallback resolves. `DISPATCH_MISSING_JOB_INVOICE_MODE=visibility` allows that resolved line to become ready for posting while retaining the `missing_job_reference_on_invoice` visibility flag. The Section 11 spec is ambiguous here; the owner must choose the policy before enabling ERP writes.

### Tally bridge

The repository includes a local-only Windows bridge for the computer running Tally Prime. It reads structured voucher XML from Tally at `http://127.0.0.1:9000` and sends authenticated batches to the hosted application. The hosted server never attempts to connect to the Tally computer’s `localhost`.

Create the standalone package on the development computer:

```bash
npm run bridge:package
```

This creates `release/paras-tally-bridge`. Copy only that folder to a permanent location on the Tally computer, such as `C:\Paras-Tally-Bridge`; the Next.js project and source environment files are not needed there.

On the Tally computer:

1. Install Node.js LTS and copy the generated `paras-tally-bridge` folder.
2. Open Tally Prime, load the correct company, and enable its HTTP server on port `9000`.
3. Double-click `start-bridge.cmd` inside that folder. When running directly from the source repository instead, use:

   ```bash
   npm run bridge:start
   ```

4. Open [http://127.0.0.1:8787](http://127.0.0.1:8787).
5. Enter the hosted application URL, exact Tally company name, finalized voucher types, and automatic-sync interval. New installations use a one-minute interval; existing saved intervals are preserved.
6. The bridge automatically creates a 256-bit token on its first start. In **Bridge identity**, select **Copy token**. No token-generation command or manually written token is required.
7. Paste that exact value into the hosted application's environment as `TALLY_BRIDGE_TOKEN`. Do not paste it into Tally Prime.
8. Set the same exact company as `TALLY_COMPANY_NAME`, enable dispatch access, deploy, select **Test Tally**, and run the first sync in report-only mode.
9. After the first sync succeeds, double-click `install-autostart.cmd` once. It installs a per-user Windows Scheduled Task that starts the bridge at every Windows login and restarts it after a crash. The bridge then syncs automatically at the interval selected in the local panel.

```dotenv
DISPATCH_ENABLED=true
ERP_DISPATCH_API_KEY=
TALLY_BRIDGE_TOKEN=tly_generated_on_the_tally_computer
TALLY_COMPANY_NAME=PARAS OFFSET PVT LTD
```

Bridge state is stored locally in ignored `bridge-data/config.json`. The token is generated with 256 bits of randomness and the local control panel binds only to `127.0.0.1`. Each batch has a unique sync ID; MongoDB stores source documents and individual lines separately in `dispatch_*` collections and advances the per-company `ALTERID` watermark only after the batch is durably recorded.

The Windows user must remain signed in, Tally Prime must be running with the configured company open, and the Tally HTTP service must remain enabled on port `9000`. The bridge control panel uses port `8787`; these are separate services. To remove startup later, run `uninstall-autostart.cmd` in the standalone folder. Uninstalling startup does not delete `bridge-data/config.json`, the token, or the saved watermark.

**Report-only cutover** records source data without automatic ERP posting. To use automatic clean writes, configure `DISPATCH_WRITE_ENABLED=true` on the hosted application and turn off **Report-only cutover** in the bridge. Current data can start before historical reconciliation finishes. Standard Tally XML does not reliably expose deleted vouchers on every installation; configure and verify an installation-specific deleted-voucher TDL feed before treating deletions as automatic.

### Current data and April backfill

Bridge 1.0.11 runs current-source sync, historical-source backfill and ERP processing independently. Source documents before **1 April 2026** are excluded. Business lists and processing selections use the Tally voucher date; ALTERID remains the change checkpoint and fetch timestamps remain operational metadata.

On a fresh installation, current sync first imports today's documents and establishes its change checkpoint. Backfill receives the complete April history in parallel, in chunks of up to 200 vouchers with a persisted document-date cursor. A bootstrap generation prevents a historical worker started before the initial live checkpoint from skipping intervening source changes. Subsequent current syncs fetch every change after the live ALTERID. Backfill never advances that checkpoint. Interrupted chunks replay safely; the cursor advances only after all source uploads in the chunk have been acknowledged.

With **Automatic sync** enabled, both source workers start automatically. **Backfill from 1 April** is also available in the local control panel and hosted connection controls; a manually started backfill continues until complete even if periodic current sync is disabled. Keep the bridge running. Each lane has its own lock, and dashboard commands are deduplicated within their lane.

New bridge uploads defer ERP evaluation, so source acknowledgement does not wait for matching or posting. Processing continues between source syncs. Clean live records post automatically when writes are enabled. Clean backfill records use a separate, server-claimed queue with strict document verification and delivery-note dependencies; no manual push is needed. Explicit report-only reconciliations remain report-only. Turning report-only off restarts the April scan to make previously received historical records eligible. Uncertain writes go through readback verification, and ambiguous matches remain held with a five-minute retry cooldown.

Independent ERP lookups run concurrently. Overlapping identical GETs share only their in-flight request; subsequent duplicate checks and post-write verification read fresh data. Verification reads each challan once per pass for a multi-item voucher. The local status panel shows the current and historical workers separately, including processing errors and timings.

Deploy the hosted app before installing the updated `release/paras-tally-bridge` program files. Preserve the installed `bridge-data` directory, token and settings. A read-only performance audit is available with `node --env-file=.env.local scripts/audit-dispatch-speed-readonly.mjs`; it reports timings and counts without writing application records or contacting ERP write endpoints.

### Hosted dispatch processing with an existing bridge

The hosted app can process stored dispatch records automatically without updating or changing the Tally bridge. Set `DISPATCH_WRITE_ENABLED=true` and the exact `TALLY_COMPANY_NAME` on the server. A dispatch administrator then enables **Automatic clean writes** on the Daily dashboard. This separately authorizes the strict received-data queue, including existing report-only imports; it does not change their import flags or the bridge configuration.

Current-day and historical processing have independent durable queues. Each verifies prior uncertain writes before selecting new work, rechecks every voucher, and preserves document-date ordering and delivery-note dependencies within its queue. Ambiguous matches, conflicting quantities, changed posted source, and unverifiable writes remain held. Stopping automatic writes revokes the queue generation before further ERP requests; already-sent requests still require readback verification.

Matching recognizes complete product title lines separately from packing/ISBN text and combines client spelling/location search alternatives. JOB-only dispatch matching does not require an FMS record unless a serial is printed. An existing delivery allocation can be verified independently of open orders using exact document, challan, party, date, quantity and unique product evidence; its saved payload then accounts for that sibling in duplicate checks before a missing voucher line is posted. Source conflicts and ambiguous allocations remain held. Live verification and remaining limits are recorded in `reports/dispatch-application-posting-fixed-2026-11-11.md`.

Source uploads and maintenance requests schedule processing after their response. To continue when no source requests arrive and no browser is open, enable `.github/workflows/dispatch-automation.yml`. Set repository secrets `DISPATCH_AUTOMATION_URL` to the HTTPS app URL and `DISPATCH_AUTOMATION_SECRET` to the server's `CRON_SECRET` (at least 32 characters). Existing `PDF_AUTOMATION_URL` / `PDF_AUTOMATION_SECRET` are accepted as fallbacks. The workflow calls `/api/automation/dispatch` every five minutes; scheduler execution can be delayed by GitHub. The endpoint cannot enable writes or change the authorized company.

Local and resident Node servers (`npm run dev` / `npm start`) also start a worker through Next.js instrumentation. It checks five seconds after startup, then thirty seconds after each batch finishes, without overlapping its own batches. It retries after temporary failures and resumes the saved queue without browser or bridge traffic. The saved administrator authorization and server write/company settings remain required. Keep the server running. Vercel uses the external scheduler above; its functions do not run this resident timer.

This worker processes data already received. It does not fetch Tally directly, and cannot add current-source/backfill concurrency to an older installed bridge. Those source-side changes require a separate bridge update.

### Cloud MCP dispatch commands

An authorized MCP assistant can save client quantity tolerances and supported standing conditions, then call `dispatch_process_pending` with the exact saved buyer name and configured company key. This processes a bounded, resumable customer voucher queue even while company-wide automation is paused. Delivery notes precede invoices; existing source review, party, cumulative quantity, duplicate, linked-DN and ERP readback checks still apply. The response reports verified results and `morePending`; the assistant should continue that queue and report remaining holds rather than claim every blocked entry was approved. Customer-only work does not authorize future entries or other customers.

`dispatch_automation_status` reports the general queue authorization, policy version, server write switch and worker health. For an explicit company-wide instruction, `dispatch_set_automation` saves a version-checked enable/pause decision and schedules hosted processing when enabled. Both processing tools require the connector's Edit and ERP Post permissions. Continuing unattended automation requires a working background worker or authenticated scheduler; enabling a policy does not itself prove that the worker is running. `DISPATCH_WRITE_ENABLED=false` remains a server-level stop.

For example: “For SURBHI AGENCIES, allow up to 20% extra cumulative quantity, save that rule, then recheck and process its pending DNs and invoices. Report any remaining blockers.” A maximum extra tolerance is different from an exact 10–20% band. Unsupported prose can be saved as assistant guidance, but is not automatically enforced by the backend. Deploy this code and refresh the connector's tool list before using the new controls.

### Google Drive access

For public single-file links, no Google credential is required; the file must be shared as “Anyone with the link”. For folders and private files, configure either a service account or Google OAuth.

Service account:

```dotenv
GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account",...}
```

Share private Drive files or folders with the service account’s `client_email` as Viewer. Store the complete JSON on one line.

Public API-key access:

```dotenv
GOOGLE_DRIVE_API_KEY=
```

OAuth access:

```dotenv
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback
```

Add the redirect URI to the Google Cloud OAuth client’s Authorized redirect URIs. The first configured ERP administrator can connect Google Drive from **Admin panel**. The encrypted refresh token is stored in MongoDB as the shared workspace connection, so other devices only need to sign in to ERP. Use the same hostname throughout the OAuth flow (`localhost`, not `127.0.0.1`).

## Application workflow

1. Sign in with a registered WhatsApp number and ERP OTP. The session lasts 30 days on that device.
2. In **Connections**, paste a Google Drive PDF or folder link and select **Scan PDFs**.
3. In **Documents**, select a queued PDF and choose **Process this PDF** or **Process next**.
4. Open **ERP mapping** and run ERP readiness checks. These are read-only checks that suggest Job Cards, operations, and machines where confidence is sufficient.
5. Review each physical source row. Confirm the exact ERP Job Card, operation, actual machine, quantity, date, and source verification note.
6. Accept any displayed caution only after checking it, then choose **Confirm & match ERP**.
7. Choose **Save to ERP**. The write intent and unique attempt ID are saved before the ERP request is made.
8. If the result cannot be verified, the row is locked and shows **Verify ERP**. Use verification or inspect the ERP Daily Log; do not resend the completion.

The application also supports **Reject row** for source rows that should not be entered. Rejected rows and rows with an ERP write attempt cannot be edited as new submissions.

## Extraction queue behavior

- PDFs are limited to 15 MB.
- Folder scans are non-recursive and include at most 500 PDFs directly inside the selected folder.
- Extraction is intentionally one PDF per action.
- A PDF stuck in `EXTRACTING` for more than 15 minutes is recovered to `FAILED`.
- New queued PDFs and failed PDFs can be processed; failed PDFs have a maximum of three extraction attempts.
- An extracted PDF can be explicitly re-extracted. Protected rows that are already matched, sending, awaiting verification, or saved are preserved.
- Exact duplicate PDF content and duplicate source rows are flagged before another ERP submission. Duplicate rows are not saved to ERP.
- The **Import JSON** action loads the bundled `src/data/pre-extracted-production.json` data without an OpenAI call. Scan the matching Drive files first; existing ERP-progress rows are protected.

## Workspace skills

Workspace administrators can edit shared skills under **Skills**:

- **Document reading skill**: guidance for page headers, row boundaries, dates, machines, quantities, and handwriting. It is added to future extraction prompts.
- **ERP matching skill**: guidance for comparing extracted rows with ERP candidates. Matching remains conservative and still requires human confirmation.
- **Machine aliases**: one `PDF name = ERP name` mapping per line.
- **Operation aliases**: one `PDF process = ERP operation` mapping per line.

Saving skills clears cached readiness results for pending rows so they are checked again with the updated rules.

## Supported Drive links

- A single PDF file link
- A folder link containing PDFs directly inside the folder

The scanner accepts `drive.google.com` and `docs.google.com` links. It does not recursively scan subfolders. A private file or folder requires OAuth or service-account access; a public file can be downloaded through its shared link.

## Data storage

The application uses these MongoDB collections:

- `files`: Drive identity, source link, queue status, extraction attempts, warnings, hashes, and extraction metadata.
- `entries`: one document per physical production row, including immutable source evidence, extracted fields, ERP mapping, readiness results, write payload, ERP response, completion ID, and audit events.
- `app_settings`: encrypted shared Google OAuth and AI credentials, provider/model selections, and workspace skills/integration settings.
- `ai_usage`: provider/model request intents, stage/file identity, status, timestamps, and provider-reported token usage.
- `auth_challenges`: short-lived, TTL-cleaned OTP challenge identity, expiry, attempt count, and consumption state.
- `dispatch_documents`: immutable Tally voucher identity plus the latest source version and source state.
- `dispatch_lines`: independently tracked voucher lines, source references, reconciliation state, and audit events.
- `dispatch_settings`: per-bridge company identity, durable `ALTERID` watermark, and last successful sync.
- `dispatch_sync_runs`: idempotent batch receipts, counts, failures, and sync audit history.
- `dispatch_audit`: line-level source, rule, override, API response, and outcome history.

The original PDFs remain in Google Drive. Extracted and reviewed data is stored in MongoDB. OpenAI, ERP, Google, and database credentials are server-only and are not sent to the browser.

## Useful commands

```bash
npm run dev      # Start the development server
npm run lint     # Run ESLint
npm test         # Run session/security tests
npm run bridge:start  # Start the local Windows Tally bridge
npm run build    # Create a production build
npm run start    # Start the production server
```

## Production notes

- Set a strong, separate `ERP_SESSION_SECRET` in production.
- Keep `.env.local` and service-account JSON out of source control.
- Configure the production Google OAuth redirect URI to match the deployed hostname.
- Use HTTPS in production so secure session cookies are enabled.

## Release checks

Use `npm ci`, then run `npm run lint`, `npm test`, `npm audit --omit=dev --audit-level=high`, and `npm run build`, followed by `npm run smoke:production`. The GitHub Actions workflow runs these checks on pushes and pull requests. Tests do not contact live ERP or AI services. Optional timing reports require `SAVE_SPEED_WRITE_REPORT=1`; ordinary tests do not modify tracked reports.

Before deploying, run `npm run check:production` with the deployment environment. For a local check, use `node --env-file=.env.local scripts/check-production.mjs`. It validates required settings, an independent session secret, administrator access, HTTPS integration URLs, MongoDB connectivity, and transaction support. It never prints credentials or writes application records.

Run `npm run test:mongo` with `TEST_MONGODB_URI` or `MONGODB_URI` to verify actual transaction rollback, unique indexes, protected-row preservation, stale extraction ownership, and concurrent OTP-send limits. For local settings, use `PRODUCTION_MONGO_TEST=1 node --env-file=.env.local --test tests/extraction-mongo.test.mjs`. Each run creates an isolated `paras_rt_...` database and deletes its test documents afterwards; empty collections/indexes remain when credentials cannot drop databases. Application databases and live ERP are never used by this test.

Production requires `ERP_SESSION_SECRET` generated independently using `openssl rand -base64 48`, and an HTTPS `GOOGLE_REDIRECT_URI` matching the exact callback registered in Google Cloud (`https://YOUR_HOST/api/auth/google/callback`). Keep the session secret stable. Moving from the development fallback to a new production secret invalidates existing sessions and requires reconnecting AI credentials encrypted under the old secret. Do not overwrite an existing production secret during deployment.

Extracted rows and their file metadata now commit in one MongoDB transaction. An incomplete extraction or failed transaction leaves the existing rows intact. Reviewed, queued, saved, and write-attempt rows are preserved; protected row indices remain stable when AI output order changes. Standalone MongoDB is unsupported for extraction, and the app never falls back to a destructive replacement.

Back up the production database and verify restoration before cutover. Smoke-test login, Drive access, extraction, review, and ERP readback on staging. Keep `DISPATCH_WRITE_ENABLED=false` and the Tally bridge in report-only mode until the installation-specific live ERP/Tally contracts are checked. The automated tests establish local safeguards; they do not certify the external ERP write contract.

The production dependency audit excludes development tools. The remaining unpatched `braces` advisory is confined to the ESLint/fast-glob development dependency chain; do not lint untrusted projects with this toolchain. Do not downgrade the Next.js ESLint configuration using `npm audit fix --force`.

## Vercel deployment

Import this repository as a Next.js project, with this directory as the project root. Use `npm ci` to install and `npm run build` to build; the release script explicitly selects webpack. The Node engine and CI use Node.js 24. Configure environment variables in Vercel instead of committing `.env.local`.

Set `MONGODB_URI`, `MONGODB_DB`, `ERP_AUTH_SERVICE_KEY`, `ERP_SCHEDULE_API_KEY`, a stable independent `ERP_SESSION_SECRET`, and `ERP_ADMIN_PHONES` or `ERP_ADMIN_USER_IDS`. Supply the required AI/Drive credentials for the workflows you will use. After Vercel assigns your stable production hostname, set `GOOGLE_REDIRECT_URI=https://YOUR_PROJECT.vercel.app/api/auth/google/callback` (or the equivalent custom domain) and register that exact URI in Google Cloud. A localhost callback is only for local development.

Use Fluid Compute and allow the existing route `maxDuration=300` settings for extraction, save workers and bridge ingestion. Confirm the duration allowed by your plan in [Vercel's function-duration documentation](https://vercel.com/docs/functions/configuring-functions/duration). Configure MongoDB network access for your deployment and run the production preflight with those same values before cutover. Keep preview deployments on a separate database with PDF and dispatch writes disabled. Run the local Windows Tally bridge on the Tally computer, not on Vercel.

Start the production cutover with PDF writes disabled. After a staging extraction/review and verified ERP readback, explicitly set `PDF_ERP_WRITE_MODE=live` for the production environment and redeploy. Keep dispatch report-only until its separate ERP/Tally validation is complete.

## Pending work and save history

ERP mapping and By group show actionable pending work. Verified saved rows and exact duplicate copies of an existing completion leave those lists; completed groups disappear. A compact “Already saved by” summary links to Save Report. Individual approval and valid group approval are reused across both views; fresh quantity/ERP warnings still require their own resolution.

By group lists the newest scanned PDFs first, using the Drive modification time when PDFs were scanned together. Within each PDF, groups follow their first physical page/row position. Saving a row does not reorder its group. Save acknowledgement releases the controls immediately; group and workspace refreshes continue in the background, and verified queue outcomes remove completed rows without waiting for those reads. ERP validation, duplicate checks and readback verification still run in the durable save worker.

An exact match to a verified completion is recorded as `ALREADY_SAVED`, with the original completion ID, saver evidence, timestamp and source reference in `existingCompletion`. It creates no new ERP write intent. Historical blocked copies are also resolved from stored verified evidence when listed. In-flight writes, missing date/shift evidence and incomplete completions remain visible for verification. Audit rows and source evidence are retained.

Save Report lists one record per scoped ERP completion and keeps matching PDF rows under its linked-source details. It contains save outcomes rather than another pending-review list. Loading requests ignore stale responses, switching groups cancels obsolete reads, clicking the selected group preserves its table, and idle save queues stop making polling requests. List refreshes use stored saver evidence instead of querying every ERP operation's history.

## Background PDF and plate triggers

Folder scanning and page extraction can run with the browser closed. The repository includes `.github/workflows/pdf-automation.yml`, scheduled every five minutes, plus a manual **Run workflow** action. GitHub scheduled runs may be delayed and require the workflow on the default branch; this is not an exact five-minute service guarantee. Vercel Hobby's built-in cron only allows daily jobs, so this workflow calls the hosted application's authenticated trigger endpoint instead.

One-time setup after deploying this code:

1. Generate a separate trigger secret with `openssl rand -hex 32`.
2. In Vercel's **Production** environment, set `PDF_AUTOMATION_ENABLED=true` and `CRON_SECRET` to that generated value. Redeploy the new code so these settings apply. Keep the existing session secret unchanged.
3. In GitHub **Settings → Secrets and variables → Actions**, add repository secrets:
   - `PDF_AUTOMATION_URL`: the current public app origin (the same origin configured as `DISPATCH_MCP_PUBLIC_URL`, without a path)
   - `PDF_AUTOMATION_SECRET`: the same value as Vercel's `CRON_SECRET`.
4. In the app, scan the intended folder once. The folder remains registered even when empty. Previously scanned folders are recovered from existing file records. The worker uses the shared Google OAuth/service-account connection and selected AI model, with the existing token budget.
5. In GitHub **Actions → Background PDF and plate automation**, select **Run workflow**. Check the PDF and plate jobs and the app's background fetch/processing status.

Each scheduled run calls `GET /api/automation/pdf?stage=scan`, then `GET /api/automation/pdf?stage=process`, with `Authorization: Bearer <CRON_SECRET>`. Each call has its own 300-second function deadline. A scan checks the least recently checked registered folder; multiple folders rotate over subsequent triggers. A processing call handles one eligible PDF page, persists its checkpoint, and resumes the next page on the next trigger. Already extracted/duplicate/JSON-only sources, permanent errors, exhausted retries, and reviewed ERP rows retain their existing protections. Only transient failures retry automatically. ERP submission still uses the existing review and save flow.

The worker requires no browser login cookie. Its dedicated secret is checked by both the API boundary and route. Overlapping scheduler runs are serialized, and the worker shares the queue lock with browser/manual extraction. `app_settings` record `pdf-automation` stores each stage's last result; `pdf_automation_sources` stores registered folders and scan times. No automatic AI request retries are sent within a page call.

For local trigger checks, start the app with local automation settings and call the same endpoint with the secret header. Use a separate database and test PDFs for live end-to-end runs: `.env.local` may point to the production database. Automated tests and `smoke:production` use mock services or unauthenticated HTTP checks and do not process live PDFs.

Plate Processing uses its own watched folder: paste the intended folder link in
**Plate Processing → Connections & settings → Automatic plate register extraction**
and click **Save folder & start** once. New PDFs and register images (JPEG, PNG,
WebP) are fetched every five minutes
and automatically extracted for review. The workflow's independent plate job
calls `/api/automation/plates?stage=scan`, then `?stage=process` using the same
secret and deployment URL. Plate background automation inherits
`PDF_AUTOMATION_ENABLED` unless `PLATE_AUTOMATION_ENABLED` explicitly overrides
it. Each scheduled process call handles one register; an open plate workspace
drains its queue continuously. Failed/in-progress AI calls are never retried
automatically, and ERP submission still requires review. See
[Plate Processing](docs/plate-processing.md) for queue and recovery details.

### Automatic source sync on Windows

Run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-tally-sheet-sync-windows.ps1 -Install` from the project. It uses the source ID from the last successful import, or an explicit `-SpreadsheetId`, and installs the hidden `ParasOffset-Automatic-Source-Sync` task. The task starts immediately and after this user logs in, checks new and updated source documents every four hours, and imports source records without posting to ERP. Existing credentials and database settings are read from the project environment.

Keep this computer on, connected to the internet, and the user logged in; sync pauses during sleep, shutdown or logout. This task receives records already available in the source; the Tally-to-source exporter must also keep running separately. Logs are in `output/tally-sheet-sync-20261121/worker.stdout.log` and `worker.stderr.log`. To pause it, stop the scheduled task and its worker; disable the task to prevent the next login from starting it.

When local XML exports leave historical rows in the Sheet, the importer selects the completed `_SyncState` hash using the content-addressed `local: data/xml/<SHA256>.xml` references. Historical rows stay in the Sheet; duplicate rows within the completed version, unverifiable references and newer incomplete headers still block import. Worker reports include `excludedSourceRows`. A failed watch cycle retries after one minute and records the error message and worker hostname; successful cycles retain the four-hour schedule.

Startup database/Google failures use the same retry loop. A persisted batch cursor lets later documents progress past invalid vouchers, while earlier source errors remain visible until revalidation succeeds. Reads reject tabs removed or replaced during a scan before accepting a checkpoint.
