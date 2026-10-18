import { groupReviewKey } from './group-review.mjs';

// Only a section header identifies the alphabet. A/B after a quantity is a
// signature/side annotation and must never split the job into separate cards.
export function sectionAlphabet(row) {
  return /\bsection\s*[:#-]?\s*([a-z])\b/i.exec(row.sourceRow || '')?.[1]?.toUpperCase()
    || /^(?:section\s*[:#-]?\s*)?([a-z])$/i.exec(String(row.sectionLabel || '').trim())?.[1]?.toUpperCase()
    || null;
}

export function sectionTotalKey(row) {
  const alphabet = sectionAlphabet(row);
  const job = groupReviewKey(row);
  const section = alphabet || String(row.sectionLabel || '').trim().toLowerCase() || 'job-group';
  return job ? JSON.stringify([job, Number(row.page), section, contextValue('side', row.side)]) : null;
}

export const sectionTotalLabel = row => sectionAlphabet(row) || String(row.sectionLabel || '').trim() || 'Job group';
export function sectionSideLabel(row) {
  const side = contextValue('side', row.side);
  return side === 'front' ? 'Front' : side === 'back' ? 'Back' : side ? `Side: ${row.side}` : 'Side unspecified';
}

export const sectionQuantityValid = row => typeof row.quantity === 'number' && Number.isFinite(row.quantity) && row.quantity > 0;
function contextValue(field, value) {
  const key = String(value ?? '').trim().toLowerCase();
  if (field === 'unit') {
    if (['sheet', 'sheets'].includes(key)) return 'sheet';
    if (['book', 'books'].includes(key)) return 'book';
    if (['piece', 'pieces', 'pc', 'pcs'].includes(key)) return 'piece';
  }
  if (field === 'side') {
    // 7-A / 5-B are signature references in this register, not Front/Back.
    if (/^\d+\s*[-–]?\s*[a-d]$/i.test(key)) return '';
    if (['f', 'front', 'front side', 'f side'].includes(key)) return 'front';
    if (['b', 'back', 'back side', 'b side'].includes(key)) return 'back';
  }
  return key;
}

export function sectionTotalSelection(rows, excluded = []) {
  const selected = new Set(excluded.map(value => value.id));
  if (selected.size !== excluded.length) throw new Error('Choose distinct excluded rows.');
  for (const value of excluded) {
    const row = rows.find(row => String(row._id || row.id) === value.id);
    if (!row || sectionQuantityValid(row) || value.confirmed !== true
      || !['PENDING_REVIEW', 'MATCHED'].includes(row.status) || row.attemptId || row.trialCompletionId || row.sectionTotal
      || ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status || row.queueStatus)) throw new Error('Only an unlocked row with missing/invalid quantity can be explicitly excluded after checking the PDF.');
  }
  return rows.filter(row => !selected.has(String(row._id || row.id)));
}

export function sectionTotalBlock(rows) {
  if (rows.length < 2) return 'At least two source rows are required.';
  if (rows.length > 100) return 'A section total supports up to 100 source rows.';
  if (rows.some(row => row.documentComplete === false && row.sourcePageComplete !== true)) return 'Complete PDF extraction for this page before creating a section total. Open Documents to resume extraction or check its error.';
  if (!sectionTotalKey(rows[0]) || new Set(rows.map(sectionTotalKey)).size !== 1) return 'Choose one PDF section/job group, page and side. Front and Back rows must be totalled separately.';
  if (rows.some(row => !['PENDING_REVIEW', 'MATCHED'].includes(row.status) || row.attemptId || row.trialCompletionId || row.sectionTotal
    || ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status || row.queueStatus))) return 'Only unlocked, unsaved source rows can be totalled.';
  const invalid = rows.filter(row => typeof row.quantity !== 'number' || !Number.isFinite(row.quantity) || row.quantity <= 0);
  if (invalid.length) return `Quantity missing or invalid: ${invalid.map(row => row.sourceRow).join(', ')}. Review these rows first.`;
  // References and print specifications may differ between signatures of the
  // same job, but incompatible production contexts cannot share a completion.
  for (const field of ['workDate', 'shift', 'unit', 'side', 'processType', 'sourceMachineName']) {
    const values = new Set(rows.map(row => contextValue(field, row[field])));
    if (values.size > 1) return `Rows have different ${field}; review them separately.`;
  }
  if (!Number.isFinite(rows.reduce((sum, row) => sum + row.quantity, 0))) return 'Total quantity is invalid.';
  return null;
}

export function sectionTotalOptions(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = sectionTotalKey(row);
    if (!key || row.sectionTotal || ['SAVED', 'ALREADY_SAVED', 'SUPERSEDED', 'REJECTED', 'IGNORED', 'CANCELLED', 'DUPLICATE'].includes(row.status)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].filter(([, items]) => items.length > 1).map(([key, items]) => ({
    key, rows: items, alphabet: sectionAlphabet(items[0]), label: sectionTotalLabel(items[0]), page: items[0].page,
    sideLabel: sectionSideLabel(items[0]),
    hasSide: Boolean(contextValue('side', items[0].side)) || rows.some(row => sectionAlphabet(row) === sectionAlphabet(items[0]) && contextValue('side', row.side)),
    quantity: items.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0), block: sectionTotalBlock(items),
    incomplete: items.some(row => typeof row.quantity !== 'number' || !Number.isFinite(row.quantity) || row.quantity <= 0),
  }));
}

export function sectionTotalChanges(rows, actor, now = new Date()) {
  const block = sectionTotalBlock(rows);
  if (block) throw new Error(block);
  const first = rows[0];
  const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  const evidence = rows.map(row => ({ id: String(row._id || row.id), page: row.page, sourceRow: row.sourceRow,
    quantity: row.quantity, reference: row.reference, printSpec: row.printSpec, side: row.side, rawText: row.rawText,
    originalSource: row.originalSource, rowId: row.rowId, sourceFingerprint: row.sourceFingerprint }));
  const join = field => [...new Set(rows.map(row => row[field]).filter(Boolean))].join(' | ');
  const normalizedSide = contextValue('side', first.side);
  const side = normalizedSide === 'front' ? 'Front' : normalizedSide === 'back' ? 'Back' : normalizedSide ? first.side : null;
  return { quantity, extractedQuantity: quantity, side, reference: join('reference'), printSpec: join('printSpec'),
    rawText: rows.map(row => `${row.sourceRow}: ${row.rawText || ''}`).join('\n'),
    originalSource: { ...first.originalSource, quantity, side, reference: join('reference'), printSpec: join('printSpec') },
    sectionTotal: { alphabet: sectionAlphabet(first), label: sectionTotalLabel(first), side, rowCount: rows.length, quantity, rows: evidence, createdBy: String(actor), createdAt: now },
    uncertainties: [...new Set(rows.flatMap(row => row.uncertainties || []))],
    extractionConfidence: Math.min(...rows.map(row => Number(row.extractionConfidence) || 0)),
    dateNeedsConfirmation: rows.some(row => row.dateNeedsConfirmation),
    sourceOperationMissing: rows.some(row => row.sourceOperationMissing),
    reviewed: false, status: 'PENDING_REVIEW', updatedAt: now,
    groupConfirmation: null, issueResolutions: [], sourceReviewApproval: null, savePrevalidation: null,
    autoReadiness: null, groupReviewHolds: [], acceptedWarnings: [],
    selectedOperationId: null, actualMachineId: null, operationConfirmedByReviewer: false,
    remarks: `File ${first.fileName} page ${first.page} Group ${sectionTotalLabel(first)} | ${sectionSideLabel(first)} | Job ${first.jobNumber || first.jobName} | ${rows.length} rows total: ${rows.map(row => row.quantity).join(' + ')} = ${quantity}`,
  };
}
