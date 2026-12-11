import { fmsEntriesForVoucherYear, fiscalStart, previousYearJobProof } from './dispatch-fiscal-year.mjs';
import { resolveManualDispatchTarget } from './dispatch-manual-submit.mjs';
import { matchingDispatchOrdersForFmsEntry, normalizeDispatchText } from './dispatch-rules.mjs';

// GET-only: finding an FMS item never creates an order or records a dispatch.
export async function lookupDispatchOrderForSerial({ jobNo, serialNumber, date, partyName = '', itemCode = '', itemName = '', description = '', previousYearEntryId }, api) {
  const allEntries = await api.findFmsEntries({ jobNo, serialNumber, voucherDate: date, includePreviousYears: true });
  const previous = allEntries.filter(entry => fiscalStart(entry.date) !== null && fiscalStart(entry.date) < fiscalStart(date)
    && Number(entry.jobNo) === Number(jobNo) && Number(entry.serialNumber) === Number(serialNumber)).filter(entry => {
      try {
        const source = { jobReference: jobNo, serialReference: serialNumber, voucherDate: date, partyName, itemName, itemCode, description, overrides: {} };
        source.overrides.previousYearJob = previousYearJobProof(source, [entry], entry.id, { type: 'user', userId: 'read-only-preview' });
        resolveManualDispatchTarget(source, [entry]); return true;
      }
      catch { return false; }
    });
  const previousYearCandidate = previous.length === 1 ? { id: previous[0].id, jobNo: previous[0].jobNo,
    serialNumber: previous[0].serialNumber, itemName: previous[0].itemName, partyName: previous[0].partyName,
    fiscalYear: `${fiscalStart(previous[0].date)}-${String(fiscalStart(previous[0].date) + 1).slice(-2)}` } : null;
  const entries = previousYearEntryId
    ? previous.filter(entry => Number(entry.id) === Number(previousYearEntryId))
    : fmsEntriesForVoucherYear(allEntries, date);
  const targets = entries.filter(entry => Number(entry.jobNo) === Number(jobNo) && Number(entry.serialNumber) === Number(serialNumber));
  if (targets.length !== 1) {
    const suggestions = targets.length ? [] : entries.filter(entry => Number(entry.jobNo) === Number(jobNo)
      && Number(entry.serialNumber) > 0 && (itemCode
        ? String(entry.itemCode || '').trim().toUpperCase() === itemCode.trim().toUpperCase()
        : itemName && normalizeDispatchText(entry.itemName) === normalizeDispatchText(itemName)));
    return { confirmed: false, previousYearCandidate, status: targets.length ? 'ambiguous_fms_item' : suggestions.length ? 'serial_mismatch' : 'fms_item_not_found', cards: [], orders: [], matchedOrderId: null,
      suggestedFmsItems: suggestions.slice(0, 10).map(entry => ({ id: entry.id, jobNo: entry.jobNo, serialNumber: entry.serialNumber,
        itemCode: entry.itemCode, itemName: entry.itemName, partyName: entry.partyName, orderQty: entry.qty })) };
  }
  const target = targets[0];
  const filters = [{ jobCardNo: jobNo }, ...(target.jobCardId != null ? [{ jobCardId: target.jobCardId }] : [])];
  const allOrders = (await Promise.all(filters.map(filter => api.listDispatchOrders(filter)))).flat();
  const orders = matchingDispatchOrdersForFmsEntry(target, allOrders, entries, partyName);
  return { confirmed: true, previousYearCandidate, status: orders.length === 1 ? 'matched' : orders.length ? 'ambiguous_orders' : 'order_not_found',
    matchedOrderId: orders.length === 1 ? orders[0].id : null, cards: [], orders,
    fmsItem: { id: target.id, jobNo: target.jobNo, serialNumber: target.serialNumber, itemName: target.itemName, partyName: target.partyName, orderQty: target.qty } };
}
