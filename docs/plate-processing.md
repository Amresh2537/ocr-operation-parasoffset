# Plate Processing

After ERP OTP login, select **Plate Processing**, then **Upload Plate Register**.
Paste a Google Drive file/folder link, scan, and import a file, or upload a PDF,
JPEG, PNG or WebP. The 15 MB limit applies per file. Drive uses the same connected
Google account/service account/API key as PDF extraction. Public file links also
work without credentials; folders require a Drive connection. Files in a folder
are listed for individual import. Existing content is deduplicated by SHA-256.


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

Approval requires a real register date. ISO YYYY-MM-DD and DD/MM/YYYY inputs are
accepted and checked as calendar dates. Written plate quantities take priority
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
