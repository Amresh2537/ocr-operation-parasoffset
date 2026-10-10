export function nextExtractionPage(file, totalPages, reextract = false) {
  const completed = reextract ? [] : (file.completedPages || []).filter(page => Number.isInteger(page) && page >= 1 && page <= totalPages);
  const page = Array.from({ length: totalPages }, (_, index) => index + 1).find(value => !completed.includes(value));
  return { page: page || null, completedPages: [...new Set(completed)].sort((a, b) => a - b) };
}

// Recover only complete JSON row objects. Never invent closing braces or values.
export function recoverExtractionRows(text, validateRow) {
  const start = /"entries"\s*:\s*\[/.exec(String(text || ''));
  if (!start) throw new Error('AI output contains no recoverable production rows.');
  const rows = [];
  let depth = 0, quoted = false, escaped = false, objectStart = -1;
  for (let i = start.index + start[0].length; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === '{') { if (depth++ === 0) objectStart = i; }
    if (char === '}' && --depth === 0 && objectStart >= 0) {
      try { rows.push(validateRow(JSON.parse(text.slice(objectStart, i + 1)))); } catch { /* Keep only schema-valid rows. */ }
      objectStart = -1;
    }
    if (char === ']' && depth === 0) break;
  }
  if (!rows.length) throw new Error('AI output contains no complete, valid production rows.');
  return { complete: false, warnings: ['AI output was truncated or invalid. Complete validated rows were recovered; this page still needs review/resume.'], entries: rows };
}
