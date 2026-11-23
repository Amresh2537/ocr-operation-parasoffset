// Reads only Sheet metadata and headers; never imports or posts source records.
import './lib/server-runtime.mjs';
const { tallySheetsClient } = await import('../src/lib/tally-google-client.js');
const spreadsheetId = process.env.TALLY_SPREADSHEET_ID || '1vwOVWTLK0vm7WOu0kAbLtulq_tW8Fas_cZCzhZE4lwU';
try {
  const sheets = await tallySheetsClient();
  const { data } = await sheets.spreadsheets.get({ spreadsheetId, fields: 'spreadsheetId,properties(title),sheets(properties)' }, { timeout: 20000 });
  const tabs = data.sheets.map(sheet => sheet.properties);
  const names = new Set(tabs.map(tab => tab.title));
  const wanted = ['Vouchers', 'Items', 'Ledgers', 'Batches', 'Orders', '_SyncState'];
  const missing = wanted.filter(name => !names.has(name));
  const ranges = wanted.filter(name => names.has(name)).map(name => `'${name}'!A1:AP1`);
  const headers = ranges.length ? (await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges, valueRenderOption: 'UNFORMATTED_VALUE' }, { timeout: 20000 })).data.valueRanges : [];
  console.log(JSON.stringify({ ok: true, spreadsheetId, title: data.properties.title,
    tabs: tabs.map(tab => ({ title: tab.title, id: tab.sheetId, rows: tab.gridProperties?.rowCount, columns: tab.gridProperties?.columnCount })),
    missing, headers: headers.map(range => ({ range: range.range, values: range.values?.[0] || [] })) }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, code: error.code || error.response?.status || null,
    message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]').slice(0, 500) }));
  process.exitCode = 1;
} finally {
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) await (await globalThis[key]?.catch(() => null))?.close();
}
