const normalize = value => String(value || '').normalize('NFKC')
  .replace(/[०-९]/g, digit => String('०१२३४५६७८९'.indexOf(digit)));

// Inspect the row's own evidence, not personnel names in its inherited header
// or a preceding job's quantity/identity copied into the structured fields.
function rowEvidence(entry) {
  const raw = normalize(entry.rawText);
  const marker = /(?:^|\|)\s*Row\s*:\s*/i.exec(raw);
  return marker ? raw.slice(marker.index + marker[0].length) : raw;
}

const personnel = /\b(?:attendance|crew|staff|workers?|employees?|labou?r|operator\s*list|helper\s*list|personnel)\b|हाज[़ि]?री|हाज़िरी|उपस्थिति|मजदूर|मज़दूर|कर्मचारी|कारीगर|वर्कर|हेल्पर\s*(?:के\s*)?नाम/i;
const roleLabel = /(?:^|[|;,\n])\s*(?:\(?\d+\)?[.:-]?\s*)?(?:operators?|helpers?|fitter(?:man)?|m\s*\/\s*c|machine\s*man|ऑपरेटर|हेल्पर|फिटर)\s*[:=–—-]/i;
const clock = /\b\d{1,2}(?::[0-5]\d)?\s*[ap]\.?m\.?\b|\b\d{1,2}:[0-5]\d\b|\d{1,2}\s*बजे/i;
const duration = /\b\d+(?:\.\d+)?\s*(?:working\s*)?(?:hours?|hrs?)\b|\d+\s*घंट[ेा]/i;
const dutyLabel = /\b(?:duty|timings?|time\s*(?:in|out)|in\s*time|out\s*time|shift\s*hours)\b|ड्यूटी|समय/i;

function hasProductionEvidence(row) {
  return /\b(?:job\s*(?:no\.?|number|card|name|#)|jc\s*[:#-]?\s*\d)|जॉब\s*(?:नं|नम्बर|नंबर|नाम)/i.test(row)
    || /\b(?:qty|quantity|counter|count|ok|total\s*books?)\s*[:=–—-]?\s*\d|(?:मात्रा|संख्या)\s*[:=–—-]?\s*\d/i.test(row)
    || /\d\s*(?:pcs?|pieces?|sheets?|books?|boxes|copies)\b|\d\s*(?:पीस|शीट|पुस्तक|किताब)/i.test(row)
    || /\d\s*[x×*]\s*(?:\d|[\p{L}])/iu.test(row)
    || /\b(?:vpk(?:o|0)|die\s*no|set\s*no|gloss|matt|varnish|film|ups|front\s*side|back\s*side)\b/i.test(row);
}

export function nonProductionRowReason(entry) {
  const row = rowEvidence(entry).trim();
  if (!row || hasProductionEvidence(row)) return null;
  // A person's name alone is ambiguous (it may also be a book/client title).
  // Exclude only explicit roster/role/duty evidence; never blacklist names.
  if (personnel.test(row) || personnel.test(normalize(entry.sourceRow))) return 'worker/attendance note';
  if (roleLabel.test(row)) {
    if (/(?:^|\|)\s*\d[\d,]*(?:\.\d+)?\s*(?=\||$)/.test(row)) return null;
    return 'worker/attendance note';
  }
  // A table's start/final production times are not an attendance roster. Keep
  // such ambiguous production records for review even if the count is unclear.
  if (/\b(?:start|end|final|finish|setup|run)\s*(?:time)?\s*[:=–—-]?\s*\d/i.test(row)) return null;
  if (clock.test(row) || duration.test(row) || dutyLabel.test(row)) {
    // Retain a plain numeric production count beside an operator/time note.
    // Times, durations and leading list numbers are not production quantities.
    const withoutTimes = row
      .replace(/\b\d{1,2}(?::[0-5]\d)?\s*(?:[ap]\.?m\.?)?\s*(?:to|[-–—]|से)\s*\d{1,2}(?::[0-5]\d)?\s*(?:[ap]\.?m\.?)?/gi, ' ')
      .replace(/\b\d{1,2}(?::[0-5]\d)?\s*[ap]\.?m\.?\b|\b\d{1,2}:[0-5]\d\b|\d{1,2}\s*बजे/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:working\s*)?(?:hours?|hrs?)\b|\d+\s*घंट[ेा]/gi, ' ')
      .replace(/^\s*\(?\d+\)?[.):-]?\s+(?=\p{L})/u, ' ');
    if (!/\d/.test(withoutTimes)) return 'worker/duty timing note';
  }
  return null;
}

export function productionOnlyExtraction(result) {
  const entries = result.entries.filter(entry => !nonProductionRowReason(entry));
  const excluded = result.entries.length - entries.length;
  if (!excluded) return result;
  return { ...result, entries, warnings: [...result.warnings,
    `Excluded ${excluded} worker/attendance or duty timing note${excluded === 1 ? '' : 's'} from production rows.`] };
}
