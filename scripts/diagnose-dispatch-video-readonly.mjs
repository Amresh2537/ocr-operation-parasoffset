// Read only: inspect the voucher and ERP identities shown in the supplied video.
// No evaluation, posting, order creation, source changes or index setup.
import { MongoClient } from 'mongodb';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';

process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 2, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000, socketTimeoutMS: 15000,
});
const measure = async (name, read) => {
  const started = Date.now();
  try {
    const data = await read();
    console.log(JSON.stringify({ name, ms: Date.now() - started, data }));
    return data;
  } catch (error) {
    console.log(JSON.stringify({ name, ms: Date.now() - started, error: { name: error.name, code: error.code, status: error.status } }));
    return [];
  }
};
const orderView = ({ id, jobCardNo, jobCardId, itemName, itemCode, partyName, orderQty, pendingQty }) =>
  ({ id, jobCardNo, jobCardId, itemName, itemCode, partyName, orderQty, pendingQty });
try {
  await client.connect();
  await measure('stored voucher lines', () => client.db(process.env.MONGODB_DB).collection('dispatch_lines')
    .find({ voucherNumber: 'POPL/1443/26-27' }, { maxTimeMS: 8000, projection: {
      itemName: 1, description: 1, jobReference: 1, serialReference: 1, challanNo: 1, dispatchDocumentNumber: 1,
      voucherDate: 1, processingState: 1, flags: 1, evaluatedAt: 1, overrides: 1,
      'automaticMatch.orderId': 1, 'suggestedMatch.orderId': 1, 'candidateOrders.id': 1,
    } }).limit(10).toArray());
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const cards = await measure('job cards', async () => (await api.findErpJobCards('1552'))
    .map(({ id, jobCardNumber, clientName }) => ({ id, jobCardNumber, clientName })));
  await measure('orders by job number', async () => (await api.listDispatchOrders({ jobCardNo: 1552 })).map(orderView));
  for (const card of cards) await measure('orders by immutable card ID', async () => {
    const rows = await api.listDispatchOrders({ jobCardId: card.id });
    return { returned: rows.length, matched: rows.filter(row => Number(row.jobCardId) === Number(card.id)).map(orderView) };
  });
  await measure('FMS items for video date', async () => (await api.findFmsEntries({ jobNo: '1552', voucherDate: '2026-11-27' }))
    .filter(row => ['2964', '2965'].includes(String(row.serialNumber)))
    .map(({ id, jobNo, jobCardId, serialNumber, itemName, itemCode, qty, partyName }) =>
      ({ id, jobNo, jobCardId, serialNumber, itemName, itemCode, qty, partyName })));
} catch (error) {
  console.log(JSON.stringify({ error: { name: error.name, code: error.code } }));
  process.exitCode = 1;
} finally { await client.close(); }
