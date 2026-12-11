// Packing arithmetic is diagnostic evidence, never an ERP quantity or billing
// allocation. Distinct components cannot be approved by splitting only the
// main invoice-line quantity across orders.
function packingQuantity(line) {
  const terms = line.split(/\s*\+\s*/);
  let quantity = 0;
  for (const term of terms) {
    const match = /^(\d+)\s*(?:PKTS?|PACKETS?|BX|BOX(?:ES)?|BUNDLES?)\s*[xX*\u00d7]\s*(\d+)$/i.exec(term.trim());
    if (!match) return null;
    const value = Number(match[1]) * Number(match[2]);
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    quantity += value;
  }
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

export const componentAllocationAction = 'Reconcile Box and Tray as separate source item rows, each mapped to its own ERP item with its printed quantity. Do not combine them or split only the main item quantity.';

export function printedDispatchComponents(row = {}) {
  const description = String(row.sourceOriginal?.description || row.description || '').replace(/_x000D_/gi, '\n');
  const lines = description.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.some(line => /^WITH\s+(?:TRAYS?|BOX(?:ES)?)\s*$/i.test(line))) return [];
  const components = [];
  let label = lines[0] || 'Main item', quantity = null;
  for (const line of lines) {
    if (/^WITH\s+(?:TRAYS?|BOX(?:ES)?)\s*$/i.test(line)) { label = line.replace(/^WITH\s+/i, ''); quantity = null; continue; }
    const packed = packingQuantity(line);
    if (packed != null) { quantity = packed; continue; }
    const serial = /\bS\.?\s*NO\.?\s*[:#-]?\s*(\d+)/i.exec(line)?.[1];
    const job = /\bJOB\s*[:#-]*\s*(\d+)/i.exec(line)?.[1];
    if (serial && job) {
      components.push({ label, job, serial, quantity });
      quantity = null;
    }
  }
  return components.length > 1 && new Set(components.map(item => `${item.job}:${item.serial}`)).size === components.length ? components : [];
}

export function dispatchComponentAllocationIssue(row) {
  const components = printedDispatchComponents(row);
  if (!components.length) return null;
  return { code: 'source_component_allocation',
    reason: `Separate physical components are printed: ${components.map(item => `JOB ${item.job} / S.No ${item.serial}: qty ${item.quantity ?? 'not verified'}`).join('; ')}. These are separate item quantities, not a split of the main line quantity.`,
    action: componentAllocationAction,
    components };
}
