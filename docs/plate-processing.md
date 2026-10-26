# Plate Processing

After ERP OTP login, select **Plate Processing**. Configure the Drive folder in
**Connections & settings**, then use **Fetch & process** on Pending registers to
fetch new PDFs and register images and extract them immediately. The 15 MB limit applies per file.
Drive uses the same connected Google account/service account/API key as PDF
extraction. The register screen has one fetch/process action; Drive link entry
lives in settings. Existing content is deduplicated by SHA-256.

## Automatic Drive extraction

Open **Connections & settings → Automatic plate register extraction**, paste the
plate register **folder** link and click **Save folder & start** once. The folder
is saved, including when it is empty. **Fetch & process** uses this saved folder
without asking for a link or local file. Opening the plate workspace checks that
folder immediately and every five minutes while it remains open. New files are
queued, downloaded and extracted automatically using the connected AI model and
existing token budget. PDF, JPEG, PNG and WebP files directly inside the folder
are included; subfolders and other file types are excluded. Files over 15 MB are skipped.
Scanning another folder changes the watched folder. Previously queued work is
retained. A first scan queues every supported file not previously seen by plate automation.

Drive file ID plus modification time deduplicates scans; content hashing then
reuses the existing register, even for another copy of the same PDF. Browser tabs
and background triggers share a durable worker lock, and manual/automatic
extraction share the same atomic register claim. Already extracted, reviewed,
approved, failed and in-progress registers are never automatically extracted
again. Failed AI calls require **Retry AI extraction** on the register. Interrupted
AI calls remain held for administrator reconciliation. A terminated download can
resume safely; failed downloads are shown in the automation status and can be
retried with **Fetch & process** after correcting Drive access. This explicit
download retry does not retry failed AI extractions. Missing AI connections pause
the queue.

The queue refreshes while automation is active without replacing unsaved reviewer
corrections. Extraction produces pending review rows; it never confirms a
register or submits plates to ERP.

For checks with the browser closed, the existing five-minute GitHub workflow
`.github/workflows/pdf-automation.yml` now has an independent plate job. It uses
the same `PDF_AUTOMATION_URL`, `PDF_AUTOMATION_SECRET` and `CRON_SECRET` setup as
PDF automation. Deploy the updated application and workflow. Plate background
triggers inherit `PDF_AUTOMATION_ENABLED`; optionally set
`PLATE_AUTOMATION_ENABLED=true` or `false` to override that setting independently.
The job calls `GET /api/automation/plates?stage=scan`, then
`GET /api/automation/plates?stage=process`, with the dedicated bearer secret.
Each process trigger handles one register; the open browser drains queued work
continuously. Scheduled runs may be delayed, as with the existing PDF workflow.

The watched folder and last stage results live in `app_settings/plate-automation`;
`plate_drive_queue` stores durable Drive work and `plate_automation_locks`
serializes concurrent scans/processors. These remain separate from production
PDF records. No production records or paid AI calls are needed for the automated
test suite.


The left sidebar provides **Pending registers**, **Saved registers**, **Daily totals**, and
**Connections & settings**, plus workspace switching and sign out. Connections
reuse the same OpenAI/Claude provider keys, model selection and token budget as
PDF Extraction. ERP administrators can connect a provider, load models and click
**Use this model**; other users can inspect the shared connection status. Private
Drive connections can also be set up here. When AI is disconnected or no model is
selected, extraction is disabled and an **Open Connections** shortcut is shown.
Return to Plate Registers after connecting and retry the failed register. Moving
between these sidebar views preserves current register corrections.

Click **Extract with AI** to use the existing AI connection and token budget.
Import/scan and job matching do not call the AI. Extraction reads component/form
rows separately and preserves job number, description, date, sets, colours,
written plates, plate size, CD/CP/mm and other raw specifications. Set-152 remains
an item reference; it is not interpreted as 152 sets. Unclear handwriting and
inherited ditto marks are flagged. Cancellation/remake entries remain distinct.

The source is stored in MongoDB GridFS (`plate_sources`). Register extraction,
corrections and approvals live in `plate_imports`, separately from production PDF
entries. Concurrent extraction is claimed atomically to avoid duplicate paid
calls. Failed extraction needs an explicit retry. A hard process termination
can leave an import in `extracting`; inspect `ai_usage` and the upstream call
before an administrator resets its status. The app does not automatically retry
a potentially billable call.

For each component, match the ERP job and explicitly choose its Job Card and
item. Matching checks both Job Number and Job Card Number and checks descriptions.
Job versions and financial years remain distinct. Items come from the exact ERP
job-name endpoint, with FMS identity keys. Approvals read fresh ERP
job cards rather than trusting client match IDs or cached suggestions.

The main quantity field is **Plates**. It displays the explicit plate count, or
sets × colours when available. Sets and colours remain optional in a collapsed
section; a positive explicit plate quantity is sufficient. Missing quantities,
invalid dates, unresolved actions and absent/closed ERP items still block submission.

**Confirm & submit** is the single register confirmation. It acknowledges source
uncertainties, displayed quantities, ERP selections and exclusions for the whole
register, records `registerConfirmation` with the user/time/version, verifies the
selected identities against fresh ERP data, then submits through the existing
idempotent save route. Per-point review checkboxes and mandatory discrepancy notes
are absent from this flow. Cancelled entries are automatically excluded. Source
transcription and physical page stay immutable. Partial/unknown submissions retain
their recovery controls; already approved records can use those controls directly.
With ERP writes off, **Confirm register** records confirmation without publishing.
Required fields are checked before opening one register-level confirmation
dialog. Cancelling the dialog sends no approval or save request. Missing fields
keep the current point open and display “Nothing submitted”; issue links let the
user choose which point to open. A successful point review alone does not remove
the register from pending; only the confirmed ERP save does.

## ERP submission

The integration uses the verified PrintFlow API contract:

1. Re-read `GET /api/job-cards?search=<job-card-number>` to find the internal ID.
2. Read `GET /api/job-cards/<internal-id>/job-names`. Preserve the exact `name`
   and `fmsEntryId` from its `jobNames` array; use FMS `jobNo` for display.
3. After confirmation, **Confirm & submit** automatically submits each made/remade component to
   `POST /api/plate-additions/from-job-card` with `jobCardId`, exact `jobName`,
   `date` in DD/MM/YYYY, positive `platesCount`, and source/component notes.
   Duplicate exact names are addressed using their verified FMS ID with
   `POST /api/plate-additions` instead.

ERP requests use existing `ERP_BASE_URL` and `ERP_AUTH_SERVICE_KEY`. Set
`PLATE_ERP_WRITE_MODE=live` to enable approved submissions. The default is off;
this switch is independent of `PDF_ERP_WRITE_MODE`. No production ERP records
were created while validating the implementation; live endpoint validation used
GET requests only.

Approval requires a real register date. DD-MM-YYYY, DD/MM/YYYY and ISO YYYY-MM-DD inputs are
accepted and checked as calendar dates. Single-digit days/months, spaces around
separators and pasted typographic separators are normalized; slash dates always
use day/month/year. Missing or impossible dates still block submission.
The calendar control replaces the row's register date with a valid ISO value;
the text field remains available for typing either supported date format.
Validation identifies a missing date or includes the rejected value in the error.
Written plate quantities take priority
when supplied and reviewed; otherwise sets × colours is saved. The screen shows
both calculated quantities and the quantities to save. Cancelled entries never
become positive plate additions; their cancellation handling remains a separate
ERP workflow. Remakes are positive additions with their type preserved in notes.

The from-job-card endpoint marks the selected FMS item `sentToPrinting=YES` and
sets its sent date if it is not already marked and dated. It preserves an existing
sent date. This follows the endpoint's item-level behavior; it does not check that
all items on a Job Card are ready, nor does it transmit files to a printer. The
app does not issue an additional blanket FMS PATCH or move every item on a card.

Each component has a durable save-attempt record in `plate_save_attempts`, keyed
by source hash and row UUID. Atomic claims prevent concurrent duplicate writes.
The batch notes contain a source marker. Existing ERP additions are checked for
that marker before posting. Successful rows retain their ERP batch IDs; a partial
save can resume its definitively failed rows without re-posting saved components.
Timeouts, process termination during a post, conflicting markers and unexpected
success bodies are held as unknown outcomes. A subsequent submission reconciles
against ERP additions; it does not re-post an unresolved write. If the marker is
absent after an unknown write, an administrator must inspect the ERP result and
save-attempt record before resetting the attempt. No automatic paid/write retries.
Different scans of the same page with different hashes are not assumed to be
duplicates; reviewers must check those against the register and existing ERP data.

The **Daily ERP plate total** screen reads `GET /api/plate-additions`, filters the
selected DD/MM/YYYY batch date and sums `platesCount`. It does not POST a daily
aggregate log, which would create a separate manual total and is not needed to
tally the actual additions.

## Reviewing points and saved history

Pending registers contains uploaded, extracted, approved but unsaved, partial,
failed and unknown-outcome registers. Open a register to see its numbered points;
select a point to view only that component's fields alongside its original page.
Previous/Next and All points preserve current corrections until they are saved.
Approval and ERP submission still apply to the whole reviewed register.

After a confirmed ERP save (`status: approved`, `erpStatus: saved`), the register
leaves the pending list immediately and appears under **Saved registers** in the
left sidebar. Saved points remain readable with their original source and ERP
batch receipts; they cannot be edited or resubmitted from that history view.
Partial or unknown submissions remain pending for reconciliation. The API reads
up to 100 recent records in each category independently, so saved history does
not crowd out pending work.

## Automatic ERP suggestions

Opening an extracted register starts background matching for its points. Matching
first searches the register number, limits candidate cards to three and loads
exact ERP item names concurrently. Repeated lookups share the 60-second master
cache; fresh approval and ERP submission verification do not use that cache.
A distinct job/component match is selected automatically. Ambiguous matches are
sent together to the connected AI provider (up to twelve rows per call), which
can choose only existing ERP card and item keys. High-confidence AI suggestions
with a matching job number are selected; other suggestions require confirmation.
The dropdowns are available under **Change ERP job / item**.
They open automatically when a card/item is missing or matching fails. Approval
waits while matching is in progress. **Retry AI for unmatched points** retries
failed suggestions together; existing selections are preserved.

AI decisions are stored in `plate_match_suggestions` by source, candidates and
provider/model. Running and failed calls are not automatically billed again.
A running suggestion left by process termination needs administrator
reconciliation; changing the reviewed source or ERP candidates creates a new
matching context. AI selection never fills missing sets, colours or dates and
never approves or submits a register.

One register confirmation replaces per-point transcription acknowledgement. Notes
are optional. Cancelled points need no ERP matching and remain excluded from plate
additions. `PLATE_ERP_WRITE_MODE=live` is the live setting; `On` does not activate
the ERP writer.

Approval messages list only pending actions. Acknowledged source uncertainties
remain in the original-transcription section and approval audit. Extraction
instructions explicitly distinguish row numbering (`1. Set 15`) from counts;
extracted written plate counts remain blank unless an explicit quantity
is visible; the reviewer may supply the actual count through **Plates**. These instructions apply to new extractions; existing rows and
unsaved reviewer corrections are not automatically rewritten.


## Row-wise submission

Open a pending row and use **Confirm & submit this row**. Only that row is
validated and confirmed; incomplete siblings do not block it. The overview's
**Confirm & submit all pending** submits the remaining rows together. Scope is
passed as `rowIds` to both review and save. `approvedRowIds` lock confirmed rows
against later edits; saved/unknown attempts keep the existing idempotency keys.

Pending displays only unfinished rows. A partially completed register appears in
both Pending (remaining rows) and Saved (completed rows and receipts). Saved rows
are read-only. Cancelled/excluded rows finish as `skipped` without plate additions.
When every row is saved or skipped, the register moves entirely out of Pending.
Receipt arrays merge atomically, preserving completed rows during concurrent
submissions of different rows. Failed/unknown rows remain pending for recovery.


## Feedback and navigation

Errors, successful actions, discard warnings and submission confirmation use a
native modal dialog in the middle of the screen. The modal traps focus and Escape
cancels confirmation; no approval/save requests are sent until the user confirms.
Issue links dismiss the popup and open the requested row. Back and Previous/Next
controls share one sticky navigation bar.

Review normalizes nullable/default fields when comparing confirmed rows. Scoped
requests preserve confirmed siblings from storage rather than comparing stale
browser copies. Confirmed rows explicitly targeted for edits remain immutable.

## Colour and form counts

New extractions count one plate per colour on each clearly identified form.
`1A: 4 col; 2-A: 2 col C+K; 3-A: BK only` produces 4 + 2 + 1 = 7 plates.
The form numbers identify forms; they do not multiply the colour counts.
`1 set 4 col; 1 set spot white` produces 4 + 1 = 5 plates. BK only and a
single spot white each mean one colour. Cancelled/crossed-out output stays excluded.

An underlined total such as “7 Plates” cross-checks its job's component sum; it
is never another component or copied into every form. Disagreements and unclear
allocation are flagged for review. Set-152 and numbered list entries still do
not imply a set quantity. Existing extracted rows and reviewer corrections stay
as saved; these instructions apply when AI extracts a new register.
