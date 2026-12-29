import { dispatchChargeNamePattern } from './dispatch-charge-kind.mjs';

// Exact cost labels only. "Printing charges for job work" can describe the
// main invoiced product, while plain PLATE/CTP can be physical goods.
const rateComponentPattern = '^(?:(?:printing|print|plates?|ctp|binding|lamination|die[ -]?cutting|creasing|foiling|coating|cutting|packing|freight|transport)\\s+(?:charges?|rates?|costs?))$';
const componentPattern = `(?:${dispatchChargeNamePattern})|(?:${rateComponentPattern})`;
const componentName = new RegExp(componentPattern, 'i');
const excludedRoles = ['charge_only', 'accounting_only'];
const text = value => String(value ?? '').trim();

export function isDispatchReportMainItem(row) {
  if (excludedRoles.includes(row.quantityRole)) return false;
  if (row.quantityRole === 'main_item_candidate') return true;
  if (row.invoiceStandaloneGoods === true && row.quantityRole === 'physical_item' && /^cartons?$/i.test(text(row.itemName))) return true;
  return !componentName.test(text(row.itemName));
}

// The same classification runs inside MongoDB, before cursor/limit. Filtering
// after pagination would create empty pages and misleading next_cursor values.
export function dispatchReportMainItemExpression() {
  const name = { $trim: { input: { $convert: { input: '$itemName', to: 'string', onNull: '', onError: '' } } } };
  return { $and: [
    { $not: [{ $in: [{ $ifNull: ['$quantityRole', ''] }, excludedRoles] }] },
    { $or: [
      { $eq: ['$quantityRole', 'main_item_candidate'] },
      { $and: [{ $eq: ['$invoiceStandaloneGoods', true] }, { $eq: ['$quantityRole', 'physical_item'] },
        { $regexMatch: { input: name, regex: '^cartons?$', options: 'i' } }] },
      { $not: [{ $regexMatch: { input: name, regex: componentPattern, options: 'i' } }] },
    ] },
  ] };
}
