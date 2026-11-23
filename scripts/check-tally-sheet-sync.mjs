// Read-only operational status for the Sheet importer.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
const spreadsheetId = process.argv[2] || process.env.TALLY_SPREADSHEET_ID;
if (!spreadsheetId || process.env.MONGODB_DB !== 'parasoffset') throw Error('Sheet ID and parasoffset database required');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const [states, latest, worker] = await Promise.all([
    db.collection('tally_sheet_sync_state').aggregate([{ $match: { spreadsheetId } }, { $group: { _id: '$status', count: { $sum: 1 } } }], { maxTimeMS: 10000 }).toArray(),
    db.collection('tally_sheet_sync_state').find({ spreadsheetId }, { projection: { updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(1).toArray(),
    db.collection('tally_sheet_sync_workers').findOne({ _id: spreadsheetId }),
  ]);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), acceptedVouchers: states.reduce((sum, state) => sum + state.count, 0), states, lastAcceptedAt: latest[0]?.updatedAt, worker }));
} finally { await client.close(); }
