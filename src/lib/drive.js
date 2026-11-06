import "server-only";
import { google } from "googleapis";
import { MAX_PDF_BYTES } from "./config";
import { readPdfStream } from "./pdf-download.mjs";
import { createVerifiedPdfCache } from './verified-pdf-cache.mjs';
import { getGoogleOAuthClient, isGoogleOAuthConfigured } from "./google-oauth";
import { PLATE_SOURCE_MIMES } from './plate-source-types.mjs';

const PDF_MIME = "application/pdf";
const GOOGLE_REQUEST_OPTIONS = { timeout: 20_000 };
const pdfCache = globalThis.__parasVerifiedPdfCache ||= createVerifiedPdfCache();

function parseServiceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const credentials = JSON.parse(raw);
    if (credentials.private_key) credentials.private_key = credentials.private_key.replace(/\\n/g, "\n");
    return credentials;
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }
}

async function driveClient() {
  const credentials = parseServiceAccount();
  if (credentials) {
    const auth = new google.auth.GoogleAuth({ credentials, scopes: ["https://www.googleapis.com/auth/drive.readonly"] });
    return google.drive({ version: "v3", auth });
  }
  const oauth = await getGoogleOAuthClient();
  if (oauth) return google.drive({ version: "v3", auth: oauth });
  if (process.env.GOOGLE_DRIVE_API_KEY) {
    return google.drive({ version: "v3", auth: process.env.GOOGLE_DRIVE_API_KEY });
  }
  return null;
}

export function parseDriveLink(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { throw new Error("Enter a valid Google Drive file or folder link."); }
  if (!["drive.google.com", "docs.google.com"].includes(url.hostname)) throw new Error("Only Google Drive links are accepted.");
  const folder = url.pathname.match(/\/folders\/([\w-]+)/);
  if (folder) return { type: "folder", id: folder[1] };
  const file = url.pathname.match(/\/file\/d\/([\w-]+)/) || url.pathname.match(/\/d\/([\w-]+)/);
  const id = file?.[1] || url.searchParams.get("id");
  if (id && /^[\w-]{10,}$/.test(id)) return { type: "file", id };
  throw new Error("Drive link does not contain a valid file or folder ID.");
}

export async function listDrivePdfs(link, { plates = false } = {}) {
  const source = parseDriveLink(link);
  const drive = await driveClient();
  if (source.type === "file") {
    if (!drive) return [{ id: source.id, name: plates ? source.id : `${source.id}.pdf`, mimeType: plates ? null : PDF_MIME, size: null, modifiedTime: "public-link" }];
    const { data } = await drive.files.get({ fileId: source.id, fields: "id,name,mimeType,size,modifiedTime,md5Checksum", supportsAllDrives: true }, GOOGLE_REQUEST_OPTIONS);
    if (!(plates ? PLATE_SOURCE_MIMES : [PDF_MIME]).includes(data.mimeType)) throw new Error(plates ? "Use a PDF, JPEG, PNG or WebP plate register." : "The Drive file is not a PDF.");
    return [data];
  }
  if (!drive) {
    if (isGoogleOAuthConfigured()) throw new Error("Connect Google Drive before scanning a folder.");
    throw new Error("Folder links require Google OAuth, GOOGLE_SERVICE_ACCOUNT_JSON, or GOOGLE_DRIVE_API_KEY.");
  }
  const files = [];
  const seenPages = new Set();
  let pageToken;
  do {
    const { data } = await drive.files.list({
      q: `'${source.id}' in parents and (${(plates ? PLATE_SOURCE_MIMES : [PDF_MIME]).map(mime => `mimeType='${mime}'`).join(" or ")}) and trashed=false`,
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)",
      pageSize: 100,
      pageToken,
      orderBy: "modifiedTime desc",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    }, GOOGLE_REQUEST_OPTIONS);
    files.push(...(data.files || []));
    pageToken = data.nextPageToken;
    if (pageToken && seenPages.has(pageToken)) throw new Error('Google Drive repeated a page token. Folder scanning was incomplete; retry the scan.');
    if (pageToken) seenPages.add(pageToken);
  } while (pageToken);
  return files;
}

export async function downloadDrivePdf(fileId, { plates = false, reuseVerified = false, timeoutMs = 30_000 } = {}) {
  const drive = await driveClient();
  if (drive && reuseVerified && !plates) return pdfCache.get(fileId, {
    readMetadata: async () => (await drive.files.get({ fileId, fields: 'md5Checksum,version,capabilities(canDownload)', supportsAllDrives: true }, GOOGLE_REQUEST_OPTIONS)).data,
    download: () => downloadPdfBytes(fileId, drive, plates, timeoutMs),
  });
  return downloadPdfBytes(fileId, drive, plates, timeoutMs);
}

async function downloadPdfBytes(fileId, drive, plates, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let body;
  let contentLength;
  if (drive) {
    const response = await drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, {
      responseType: "stream", signal, timeout: timeoutMs, retry: false,
    });
    body = response.data;
    contentLength = response.headers.get("content-length");
  } else {
    const response = await fetch(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`, { redirect: "follow", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Public Drive download failed (HTTP ${response.status}).`);
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("pdf") && contentType.includes("text/html")) {
      await response.body?.cancel();
      throw new Error("Drive file is private. Connect Google Drive, or share it as ‘Anyone with the link’.");
    }
    body = response.body;
    contentLength = response.headers.get("content-length");
  }
  return readPdfStream(body, { maxBytes: MAX_PDF_BYTES, contentLength, signal, validatePdf: !plates });
}
