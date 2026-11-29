// Read only the specified JC/S.No and its dispatch-service order evidence.
import './lib/server-runtime.mjs';
import { lookupDispatchOrderForSerial } from '../src/lib/dispatch-order-lookup.mjs';
const api = await import('../src/lib/dispatch-erp-client.js');
const [jobNo, serialNumber, date, partyName = ''] = process.argv.slice(2);
if (!/^\d+$/.test(jobNo || '') || !/^\d+$/.test(serialNumber || '') || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw Error('Provide JC, S.No and voucher date');
const entries = await api.findFmsEntries({ jobNo, serialNumber, voucherDate: date });
const targets = entries.filter(entry => Number(entry.jobNo) === Number(jobNo) && Number(entry.serialNumber) === Number(serialNumber));
const orders = await api.listDispatchOrders({ jobCardNo: jobNo });
const internalOrders = targets[0]?.jobCardId ? await api.listDispatchOrders({ jobCardId: targets[0].jobCardId }) : [];
const result = await lookupDispatchOrderForSerial({ jobNo, serialNumber, date, partyName }, api);
console.log(JSON.stringify({ result, fmsTargets: targets, jcOrders: orders.filter(order => Number(order.jobCardNo) === Number(jobNo)),
  internalCardOrders: internalOrders.filter(order => targets.some(entry => Number(order.jobCardId) === Number(entry.jobCardId))),
  databaseMutations: 0, erpWrites: 0 }));
