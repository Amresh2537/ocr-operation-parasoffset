// Explicit service labels only. Plain PLATE/CTP items can be physical goods.
export const dispatchChargeNamePattern = '^(?:shrink\\s*wrap|cartons?|bundles?|graning(?: charges)?|graining(?: charges)?|exposing(?:\\s*\\(.*\\))?|spot\\s*u\\.?\\s*v(?: charges)?|frame cha(?:r)?ges|freight charges|packing charges|(?:ctp\\s+)?plates? charges?|ctp charges?|lamination charges?|binding charges?|die[ -]?cutting charges?|creasing charges?|foiling charges?|coating charges?|cutting charges?|transport charges?)$';
const chargeName = new RegExp(dispatchChargeNamePattern, 'i');
export const isDispatchServiceCharge = row => {
  // A standalone, explicitly physical CARTON is a sold product, whereas
  // cartons alongside printed goods are packing charge context.
  if (row.invoiceStandaloneGoods && row.quantityRole === 'physical_item' && /^cartons?$/i.test(String(row.itemName || '').trim())) return false;
  return row.quantityRole === 'charge_only' || chargeName.test(String(row.itemName || '').trim());
};

export function invoiceBillingLineRoles(rows) {
  if (rows.some(row => !isDispatchServiceCharge(row))) return rows;
  return rows.map(row => row.quantityRole === 'physical_item' && /^cartons?$/i.test(String(row.itemName || '').trim())
    ? { ...row, invoiceStandaloneGoods: true } : row);
}
