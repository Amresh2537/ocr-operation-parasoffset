export const isLamination = value => /laminat/i.test(String(value || ''));
export const isManualLamination = value => isLamination(value) && /manual|hand\b/i.test(String(value || ''));
export const isAutoLamination = value => isLamination(value) && /auto(?:matic)?/i.test(String(value || '')) && !isManualLamination(value);
export const laminationSource = source => isLamination(source.processType) || isLamination(source.sourceMachineName);
export const eligibleMachines = (machines, source = {}) => (machines || []).filter(machine => Number(machine.id) !== 48 && !isManualLamination(machine.name) && (!laminationSource(source) || (Number(machine.id) === 12 && isAutoLamination(machine.name))));
export const matchingMachineName = source => laminationSource(source) ? 'AUTO LAMINATION' : source.sourceMachineName;

export function explicitShift(rawText) {
  const header = String(rawText || '').split(/\|\s*(?:Section|Row):/i)[0];
  const match = header.match(/\b(Night|Day)\b/i);
  return match ? match[1].toLowerCase() === 'night' ? 'Night' : 'Day' : null;
}
export function sourceShift(source) {
 return explicitShift(source.rawHeaderText) || explicitShift(source.rawText) || explicitShift(source.sourceRow) || explicitShift(source.sectionLabel);
}
export const productionShift = source => sourceShift(source) || (source.shiftConfirmedByReviewer && /^(Day|Night)$/i.test(String(source.shift || '')) ? /^night$/i.test(source.shift) ? 'Night' : 'Day' : 'Day');
export function applyProductionPolicy(source) {
 const shift = productionShift(source);
 const shiftDefaultedToDay = !sourceShift(source) && shift === 'Day';
 return { ...source, shift, shiftDefaultedToDay, shiftNote: shiftDefaultedToDay ? 'Shift defaulted to Day' : '', ...(laminationSource(source) ? { processType: 'AUTO LAMINATION', laminationPolicy: 'prior-auto-step' } : {}) };
}
export function extractedQuantityWarning(source) {
  const extracted = source.originalSource?.quantity ?? source.extractedQuantity;
  if (extracted == null || !Number.isFinite(Number(extracted)) || Number(extracted) <= 0 || Number(source.quantity) <= Number(extracted)) return [];
  return [`Reviewed quantity ${source.quantity} is higher than PDF-extracted quantity ${Number(extracted)}. Verify the correction; saving is allowed after confirmation.`];
}
