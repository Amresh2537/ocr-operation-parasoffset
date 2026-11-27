import { fmsEntriesForVoucherYear } from './dispatch-fiscal-year.mjs';
import { matchingDispatchOrdersForFmsEntry } from './dispatch-rules.mjs';

// GET-only: finding an FMS item never creates an order or records a dispatch.
export async function lookupDispatchOrderForSerial({ jobNo, serialNumber, date, partyName = '' }, api) {
  const entries = fmsEntriesForVoucherYear(await api.findFmsEntries({ jobNo, serialNumber, voucherDate: date }), date);
  const targets = entries.filter(entry => Number(entry.jobNo) === Number(jobNo) && Number(entry.serialNumber) === Number(serialNumber));
  if (targets.length !== 1) return { confirmed: false, status: targets.length ? 'ambiguous_fms_item' : 'fms_item_not_found', cards: [], orders: [], matchedOrderId: null };
  const target = targets[0];
  const filters = [{ jobCardNo: jobNo }, ...(target.jobCardId != null ? [{ jobCardId: target.jobCardId }] : [])];
  const allOrders = (await Promise.all(filters.map(filter => api.listDispatchOrders(filter)))).flat();
  const orders = matchingDispatchOrdersForFmsEntry(target, allOrders, entries, partyName);
  return { confirmed: true, status: orders.length === 1 ? 'matched' : orders.length ? 'ambiguous_orders' : 'order_not_found',
    matchedOrderId: orders.length === 1 ? orders[0].id : null, cards: [], orders,
    fmsItem: { id: target.id, jobNo: target.jobNo, serialNumber: target.serialNumber, itemName: target.itemName, partyName: target.partyName, orderQty: target.qty } };
}
