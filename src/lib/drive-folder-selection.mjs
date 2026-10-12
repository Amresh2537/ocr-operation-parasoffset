export function driveFolderLink(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (!['drive.google.com', 'docs.google.com'].includes(url.hostname)) return null;
    const match = url.pathname.match(/\/folders\/([\w-]+)/);
    return match ? `https://drive.google.com/drive/folders/${match[1]}` : null;
  } catch { return null; }
}

// Files arrive newest first. Reuse their actual scanned folder, never infer a
// parent from a PDF file ID or search unrelated folders in the Drive account.
export function scannedDriveFolders(files) {
  return [...new Set(files.map(file => driveFolderLink(file.sourceLink)).filter(Boolean))];
}
