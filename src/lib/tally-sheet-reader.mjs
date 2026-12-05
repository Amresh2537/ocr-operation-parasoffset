import { SHEET_TABLES, tableRecords, readSheetState, changedSheetKeys, sheetBundle } from './tally-sheet-sync.mjs';
const quote = name => `'${name.replaceAll("'", "''")}'`;
const col = count => { let value = '', n = count; while (n) { n--; value = String.fromCharCode(65 + n % 26) + value; n = Math.floor(n / 26); } return value; };
const requests = { timeout: 30000 };
async function values(sheets, spreadsheetId, ranges) {
  const result = [];
  for (let offset = 0; offset < ranges.length; offset += 50) {
    const selected = ranges.slice(offset, offset + 50);
    const { data } = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: selected, valueRenderOption: 'UNFORMATTED_VALUE' }, requests);
    if (data.valueRanges?.length !== selected.length) throw Error('Incomplete Sheets range response');
    result.push(...data.valueRanges.map(range => range.values || []));
  }
  return result;
}
function blocks(indices) {
  const ranges = [];
  for (const index of indices) {
    const last = ranges.at(-1);
    if (last && index === last.end + 1) last.end = index;
    else ranges.push({ start: index, end: index });
  }
  return ranges;
}
export async function readTallySheet(sheets, spreadsheetId, saved = new Map(), { limit = 20, isolateInvalid = false, afterKey = null } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid Sheet sync batch size');
  const { data } = await sheets.spreadsheets.get({ spreadsheetId, fields: 'spreadsheetId,sheets(properties)' }, requests);
  const metadata = new Map(data.sheets.map(sheet => [sheet.properties.title, sheet.properties]));
  for (const name of Object.keys(SHEET_TABLES)) if (!metadata.has(name)) throw Error(`Required Sheet tab missing: ${name}`);
  const stateRange = `${quote('_SyncState')}!A1:E${metadata.get('_SyncState').gridProperties.rowCount}`;
  const [stateValues] = await values(sheets, spreadsheetId, [stateRange]);
  const stateRecords = tableRecords('_SyncState', stateValues[0] || [], stateValues.slice(1).map((row, index) => ({ _row: index + 2, values: row })));
  const states = readSheetState(stateRecords);
  const changed = changedSheetKeys(states, saved);
  const offset = changed.length ? (changed.indexOf(afterKey) + 1) % changed.length : 0;
  const keys = new Set([...changed.slice(offset), ...changed.slice(0, offset)].slice(0, limit));
  const cursorKey = [...keys].at(-1) || null;
  const absentCompletedKeys = [...saved.keys()].filter(key => !states.has(key)).length;
  if (!keys.size) return { bundles: [], states, unchanged: states.size, remaining: 0, scannedStateRows: states.size, detailRows: 0, absentCompletedKeys };
  const names = Object.keys(SHEET_TABLES).filter(name => name !== '_SyncState');
  const headerRanges = names.map(name => `${quote(name)}!A1:${col(SHEET_TABLES[name].length)}1`);
  const headers = await values(sheets, spreadsheetId, headerRanges);
  names.forEach((name, index) => tableRecords(name, headers[index][0] || [], []));
  const keyRanges = names.map(name => `${quote(name)}!A2:A${Math.max(2, metadata.get(name).gridProperties.rowCount)}`);
  const keyValues = await values(sheets, spreadsheetId, keyRanges);
  const parts = names.flatMap((name, index) => blocks(keyValues[index].flatMap((row, i) => keys.has(String(row[0] || '')) ? [i + 2] : []))
    .map(block => ({ name, ...block, range: `${quote(name)}!A${block.start}:${col(SHEET_TABLES[name].length)}${block.end}` })));
  const detail = parts.length ? await values(sheets, spreadsheetId, parts.map(part => part.range)) : [];
  const keysAfter = await values(sheets, spreadsheetId, keyRanges);
  const [stateAfterValues] = await values(sheets, spreadsheetId, [stateRange]);
  const { data: afterMetadata } = await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets(properties)' }, requests);
  const metadataAfter = new Map(afterMetadata.sheets.map(sheet => [sheet.properties.title, sheet.properties]));
  for (const name of Object.keys(SHEET_TABLES)) {
    const prior = metadata.get(name), current = metadataAfter.get(name);
    if (!current || current.sheetId !== prior.sheetId) throw Error(`Sheet tab replaced or removed during read: ${name}`);
    if (prior.gridProperties.rowCount !== current.gridProperties.rowCount)
      throw Error('Sheet grid resized during read; retry without saving a checkpoint');
  }
  if (JSON.stringify(keyValues) !== JSON.stringify(keysAfter)) throw Error('Sheet rows moved during read; retry without saving a checkpoint');
  const after = readSheetState(tableRecords('_SyncState', stateAfterValues[0] || [], stateAfterValues.slice(1).map((row, index) => ({ _row: index + 2, values: row }))));
  for (const key of keys) if (JSON.stringify(states.get(key)) !== JSON.stringify(after.get(key))) throw Error('Sheet voucher changed or is incomplete; retry without saving a checkpoint');
  const tables = Object.fromEntries(names.map(name => [name, []]));
  parts.forEach((part, index) => tables[part.name].push(...tableRecords(part.name, SHEET_TABLES[part.name], detail[index].map((row, i) => ({ _row: part.start + i, values: row })))));
  const bundles = [], bundleErrors = [];
  for (const key of keys) {
    try { bundles.push(sheetBundle(key, tables, states.get(key))); }
    catch (error) {
      if (!isolateInvalid) throw error;
      bundleErrors.push({ key, status: 'SOURCE_INVALID', reason: error.message,
        voucherNumbers: [...new Set(tables.Vouchers.filter(row => row.Key === key).map(row => row.Number))] });
    }
  }
  return { bundles, bundleErrors, states, unchanged: states.size - changed.length, remaining: changed.length - keys.size,
    scannedStateRows: states.size, detailRows: Object.values(tables).reduce((sum, rows) => sum + rows.length, 0), absentCompletedKeys, cursorKey };
}
