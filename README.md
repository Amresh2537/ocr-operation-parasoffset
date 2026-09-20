# Paras PDF Extraction Desk

Next.js application that scans Google Drive PDFs, extracts structured production-register rows, maps reviewed rows to live Paras Offset ERP Job Cards/operations, and saves verified production completions with a MongoDB audit trail.

## Setup

1. Copy `.env.example` to `.env.local`.
2. Add `MONGODB_URI` and `OPENAI_API_KEY`.
3. Add the Paras Offset ERP keys as `ERP_AUTH_SERVICE_KEY` and `ERP_SCHEDULE_API_KEY`. Paste values only, without a `Bearer` prefix. `ERP_BASE_URL` defaults to `https://parasfms.replit.app`.
4. For a private Drive folder, either configure Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`) or use a service account. Enable the Google Drive API in both cases.
5. For OAuth, add `http://localhost:3000/api/auth/google/callback` to the OAuth client's Authorized redirect URIs, then use **Connect Google Drive** in the app.
6. Start the app:

```bash
npm run dev
```

Open `http://localhost:3000`.

## Production workflow

1. Connect Google Drive and sign in to Paras Offset with WhatsApp OTP.
2. Scan a Drive PDF/folder and process one queued PDF.
3. Review every extracted source row. Search/select the exact ERP Job Card, operation, and actual machine.
4. Confirm the match. The server re-reads ERP data and blocks Job/JC, process, reference, unit, machine, duplicate, or pending-quantity conflicts.
5. Use **Save to ERP**. The write intent and unique attempt ID are stored before the POST. Unknown outcomes cannot be resent; use **Verify ERP** instead.

## Supported Drive links

- Public single PDF: works without Google credentials when sharing is “Anyone with the link”.
- Private single PDF: requires connected Google OAuth or service-account access.
- Folder link: requires connected Google OAuth, `GOOGLE_SERVICE_ACCOUNT_JSON`, or `GOOGLE_DRIVE_API_KEY` for public content.

The scanner reads up to 500 PDFs directly inside the selected folder. It does not recursively scan subfolders. PDFs are limited to 15 MB and extraction is intentionally one file per action.

## MongoDB collections

- `files`: Drive identity, queue state, attempts, warnings and extraction status.
- `entries`: one document per physical production row, including immutable source evidence, reviewed ERP mapping, write intent, response, completion ID, and audit events.

Google Sheet/Google Doc is not required. The original PDF remains in Drive; extracted and mapped data is stored in MongoDB. OpenAI, ERP, Google, and database secrets remain server-only and are never sent to the browser.
# ocr-operation-parasoffset
