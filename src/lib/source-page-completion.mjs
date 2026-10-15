// A page-scoped total does not depend on OCR of unrelated pages. File
// checkpoints take precedence over row metadata left by an earlier run.
export function sourcePageComplete(row, file) {
  if (Array.isArray(file?.completedPages)) {
    return file.completedPages.includes(Number(row.page));
  }
  return file?.documentComplete === true || row.sourcePageComplete === true || row.documentComplete === true;
}
