import { fmsEntriesForVoucherYear } from './dispatch-fiscal-year.mjs';

const text = value => String(value ?? '').normalize('NFKC').trim();
const party = value => text(value).replace(/\s+/g, ' ').toUpperCase();
const sameNumber = (a, b) => /^\d+$/.test(text(a)) && /^\d+$/.test(text(b)) && Number(a) === Number(b);
const sameReference = (a, b) => text(a) !== '' && text(a).toUpperCase() === text(b).toUpperCase();
const matchesReference = (key, actual, expected) => sameReference(actual, expected)
  || (key === 'challanNo' && text(actual).split(/[,;\n]+/).some(value => sameReference(value, expected)));
const unique = rows => [...new Map(rows.map(row => [row.id == null ? JSON.stringify(row) : String(row.id), row])).values()];
const view = (row, fields) => Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
const orderFields = ['id', 'jobCardNo', 'jobCardId', 'partyName', 'itemName', 'itemCode', 'orderQty', 'pendingQty', 'dispatchQty', 'poNo'];
const transactionFields = ['id', 'dispatchType', 'dnNo', 'invoiceNo', 'challanNo', 'dispatchDate', 'dispatchQty', 'effectiveQty', 'itemName', 'itemCode', 'partyName', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'orderId', 'createdBy'];
const fmsView = row => ({ id: row.id, job: row.jobNo, jobCardId: row.jobCardId, serial: row.serialNumber, date: row.date,
  customer: row.partyName, item: row.itemName, itemCode: row.itemCode, quantity: row.qty });
const sameFmsCard = (entry, card) => party(entry.partyName) !== '' && party(entry.partyName) === party(card.clientName)
  && (entry.jobCardId != null ? sameNumber(entry.jobCardId, card.id) : sameNumber(entry.jobNo, card.jobCardNumber));
const sameItem = (row, entry) => (text(row.itemName) !== '' && party(row.itemName) === party(entry.itemName))
  || (text(row.itemCode) !== '' && sameReference(row.itemCode, entry.itemCode));

// This read-only lookup is deliberately separate from posting/duplicate guards.
export async function dispatchErpLookup(input, api) {
  const { job, serialNumber, challanNo, dnNo, invoiceNo, date, partyName } = input;
  if (![job, serialNumber, challanNo, dnNo, invoiceNo].some(value => text(value))) {
    throw Object.assign(new Error('Provide a job card, serialNumber (job number/S.No), challanNo, dnNo or invoiceNo.'), { status: 400 });
  }
  if (serialNumber && !date) throw Object.assign(new Error('A date is required for a fiscal-year job number/S.No lookup.'), { status: 400 });
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date))
    throw Object.assign(new Error('Provide a valid date in YYYY-MM-DD format.'), { status: 400 });
  const searched = { ...input, dateScope: 'Date scopes FMS items only; orders and transactions are searched across all dates.' };
  const notes = ['An empty lookup means not found by these searches, never proof that goods were not dispatched or are absent from ERP.', 'FMS dispatched quantities are omitted because they are not reliable dispatch evidence. Use individual transactions; order totals are separate.', 'Physical totals use effectiveQty; invoice-only transactions must not add their gross quantity again.'];
  const documentFilters = Object.fromEntries(Object.entries({ challanNo, dnNo, invoiceNo }).filter(([, value]) => text(value)));
  const documentMatch = row => Object.entries(documentFilters).every(([key, value]) => matchesReference(key, row[key], value));
  const buyerMatch = row => !partyName || party(row.partyName) === party(partyName);
  let entries = serialNumber ? await api.findFmsEntries({ serialNumber: String(Number(serialNumber)), voucherDate: date }) : [];
  entries = fmsEntriesForVoucherYear(entries, date).filter(row => (!serialNumber || sameNumber(row.serialNumber, serialNumber)) && (!job || sameNumber(row.jobNo, job)) && buyerMatch(row));
  let transactions = Object.keys(documentFilters).length ? (await api.listDispatchTransactions(documentFilters)).filter(documentMatch) : [];
  // ERP's challan filter may compare the entire stored list ("1498,1499,1534")
  // instead of an individual challan. A complete, bounded read is the fallback;
  // pagination failures propagate rather than representing a partial read as empty.
  if (challanNo && !transactions.length) transactions = (await api.listDispatchTransactions({})).filter(documentMatch);
  const jobs = [...new Set([job, ...entries.map(row => row.jobNo), ...transactions.filter(buyerMatch).map(row => row.jobCardNo)].filter(value => /^\d+$/.test(text(value))).map(value => String(Number(value))))];
  const cards = unique((await Promise.all(jobs.map(value => api.findErpJobCards(value)))).flat())
    .filter(card => jobs.some(value => sameNumber(card.jobCardNumber, value)))
    .filter(card => !partyName || party(card.clientName) === party(partyName))
    .filter(card => !serialNumber || entries.some(row => sameFmsCard(row, card)));
  if (!serialNumber) entries = fmsEntriesForVoucherYear(unique((await Promise.all(jobs.map(jobNo => api.findFmsEntries({ jobNo, voucherDate: date })))).flat()), date)
    .filter(row => jobs.some(value => sameNumber(row.jobNo, value)) || cards.some(card => sameNumber(row.jobCardId, card.id)));
  const unverifiedFmsItems = entries.filter(row => !buyerMatch(row) || !cards.some(card => sameFmsCard(row, card)))
    .map(row => ({ ...fmsView(row), reason: 'NUMBERING_CLASH_OR_UNVERIFIED_IDENTITY' }));
  entries = entries.filter(row => buyerMatch(row) && cards.some(card => sameFmsCard(row, card)));
  // Query both keys: legacy orders can have a reused number or an absent number.
  // Reapply identity checks locally because ERP filters may be partial/ignored.
  const filters = [...jobs.map(jobCardNo => ({ jobCardNo })), ...cards.filter(card => card.id != null).map(card => ({ jobCardId: card.id }))];
  const orders = unique((await Promise.all(filters.map(filter => api.listDispatchOrders(filter)))).flat());
  transactions = unique([...transactions, ...(await Promise.all(filters.map(filter => api.listDispatchTransactions(filter)))).flat()]);
  const related = row => jobs.some(value => sameNumber(row.jobCardNo, value)) || cards.some(card => sameNumber(row.jobCardId, card.id));
  const cardIdentity = (row, card) =>
    party(row.partyName) !== '' && party(row.partyName) === party(card.clientName)
    && (row.jobCardId != null ? sameNumber(row.jobCardId, card.id) : sameNumber(row.jobCardNo, card.jobCardNumber));
  const identity = row => buyerMatch(row) && cards.some(card => cardIdentity(row, card));
  const identityOrders = orders.filter(identity);
  const serialItemMatch = row => !serialNumber || entries.some(entry => sameItem(row, entry)
    && cards.some(card => sameFmsCard(entry, card) && cardIdentity(row, card)));
  const matchedOrders = identityOrders.filter(serialItemMatch);
  const unverifiedOrders = identityOrders.filter(row => !serialItemMatch(row)).map(row => ({ ...view(row, orderFields), reason: 'ITEM_NOT_CONFIRMED_FOR_SERIAL' }));
  const orderIds = new Set(identityOrders.map(row => String(row.id)));
  const transactionOrderId = row => row.dispatchOrderId ?? row.orderId;
  const transactionIdentity = row => identity(row) || (row.jobCardId == null && orderIds.has(String(transactionOrderId(row))) && buyerMatch(row)
    && identityOrders.some(order => String(order.id) === String(transactionOrderId(row)) && party(order.partyName) === party(row.partyName)));
  const transactionSerialMatch = row => serialItemMatch(row) || (serialNumber && matchedOrders.some(order =>
    String(order.id) === String(transactionOrderId(row)) && party(order.partyName) === party(row.partyName)));
  // An exact document reference proves the transaction exists independently of
  // card resolution. Preserve its recorded identity without inferring a mapping.
  const documentOnly = !job && !serialNumber && Object.keys(documentFilters).length > 0;
  const matchingTransactions = transactions.filter(row => documentMatch(row) && buyerMatch(row)
    && (transactionIdentity(row) || documentOnly) && transactionSerialMatch(row));
  const numberingClashes = orders.filter(row => related(row) && !identity(row)).map(row => ({ ...view(row, orderFields), reason: 'NUMBERING_CLASH_OR_UNVERIFIED_IDENTITY' }));
  const unverifiedTransactions = transactions.filter(row => documentMatch(row) && (related(row) || orderIds.has(String(transactionOrderId(row)))) && !matchingTransactions.includes(row))
    .map(row => ({ ...view(row, transactionFields), reason: transactionIdentity(row) && !transactionSerialMatch(row) ? 'ITEM_NOT_CONFIRMED_FOR_SERIAL' : 'NUMBERING_CLASH_OR_UNVERIFIED_IDENTITY' }));
  if (!matchingTransactions.length) notes.push('No matching dispatch transactions were found by the searches above. Dispatch status remains unverified.');
  return {
    searched, resolvedJobCards: jobs, status: matchingTransactions.length ? 'transactions_found' : 'not_found_by_lookup',
    orders: matchedOrders.map(row => view(row, orderFields)), numberingClashes, unverifiedOrders,
    cards: cards.map(row => ({ id: row.id, job: row.jobCardNumber, customer: row.clientName, items: row.jobNames })),
    fmsItems: entries.map(fmsView), unverifiedFmsItems,
    transactions: matchingTransactions.map(row => view(row, transactionFields)), unverifiedTransactions, notes,
  };
}
