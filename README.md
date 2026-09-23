# Paras PDF Extraction Desk

Next.js application that scans Google Drive PDFs, extracts structured production-register rows, maps reviewed rows to live Paras Offset ERP Job Cards/operations, and saves verified production completions with a MongoDB audit trail.

## Setup

1. Copy `.env.example` to `.env.local`.
2. Add `MONGODB_URI` and `OPENAI_API_KEY`.
3. Add the Paras Offset ERP keys as `ERP_AUTH_SERVICE_KEY` and `ERP_SCHEDULE_API_KEY`. Paste values only, without a `Bearer` prefix. `ERP_BASE_URL` defaults to `https://parasfms.replit.app`.
   Add the administrator's country-code WhatsApp number to `ERP_ADMIN_PHONES` (comma-separated for multiple admins). `ERP_ADMIN_USER_IDS` can additionally allow specific ERP user IDs.
4. For a private Drive folder, either configure Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`) or use a service account. Enable the Google Drive API in both cases.
5. For OAuth, add `http://localhost:3000/api/auth/google/callback` to the OAuth client's Authorized redirect URIs. On the first admin ERP login, authorize Google Drive once from **Admin panel**. The encrypted refresh token is stored in MongoDB as the shared workspace connection, so other devices only need the normal ERP login. Open the app on the same hostname (`localhost`, not `127.0.0.1`) during that first OAuth callback.
6. Start the app:

```bash
npm run dev
```

Open `http://localhost:3000`.

## Production workflow

1. Sign in to Paras Offset with WhatsApp OTP. The first administrator login completes the one-time shared Google Drive authorization; OpenAI uses the server-side API key automatically.
2. Scan a Drive PDF/folder and process one queued PDF.
3. Review every extracted source row. Search/select the exact ERP Job Card, operation, and actual machine.
4. Confirm the match. The server re-reads ERP data and blocks Job/JC, process, reference, unit, machine, duplicate, or pending-quantity conflicts.
5. Use **Save to ERP**. The write intent and unique attempt ID are stored before the POST. Unknown outcomes cannot be resent; use **Verify ERP** instead.

Extraction jobs that remain in `EXTRACTING` for more than 15 minutes are recovered to `FAILED`. **Process next** only processes new queued PDFs; failed PDFs require an explicit retry and are limited to three attempts. Exact duplicate PDF content is detected before another OpenAI extraction call.

Workspace administrators can maintain shared **Skills** under Workspace Setup. Document-reading guidance is added to future OpenAI extraction requests, matching guidance is used during AI Job Card comparison, and explicit `PDF name = ERP name` alias rules are used by deterministic machine and operation matching. Saving a skill clears cached readiness results for pending rows so they are checked again with the new rules.

## Supported Drive links

- Public single PDF: works without Google credentials when sharing is “Anyone with the link”.
- Private single PDF: requires connected Google OAuth or service-account access.
- Folder link: requires connected Google OAuth, `GOOGLE_SERVICE_ACCOUNT_JSON`, or `GOOGLE_DRIVE_API_KEY` for public content.

The scanner reads up to 500 PDFs directly inside the selected folder. It does not recursively scan subfolders. PDFs are limited to 15 MB and extraction is intentionally one file per action.

## MongoDB collections

- `files`: Drive identity, queue state, attempts, warnings and extraction status.
- `entries`: one document per physical production row, including immutable source evidence, reviewed ERP mapping, write intent, response, completion ID, and audit events.
- `app_settings`: encrypted shared Google Drive OAuth credentials and workspace-level integration settings.

Google Sheet/Google Doc is not required. The original PDF remains in Drive; extracted and mapped data is stored in MongoDB. OpenAI, ERP, Google, and database secrets remain server-only and are never sent to the browser.
# ocr-operation-parasoffset
