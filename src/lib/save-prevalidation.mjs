import { createHash } from 'node:crypto';
const fields = ['jobNumber','jobCardNumber','jobCardKey','jobName','jobNameSearch','clientName','sourceGroup','sourceParty','selectedOperationId','actualMachineId','sourceMachineName','processType','quantity','unit','workDate','shift','remarks','reference','operator','rawText','rawHeaderText','sourceOperationMissing','operationConfirmedByReviewer','originalSource','extractedQuantity'];
export function validationFingerprint(row) {
 return createHash('sha256').update(JSON.stringify(fields.map(key=>row[key] ?? null))).digest('hex');
}
export function createPrevalidation(canonical, selectedCard, warnings, actor, at = new Date()) {
 const cardFields=['jobCardNumber','jobNumber','cardKey','financialYear','clientName','jobName','names','references','description','closed'];
 return { version: 1, fingerprint: validationFingerprint(canonical), validatedAt: at, validatedBy: String(actor), selectedCard: Object.fromEntries(cardFields.map(key=>[key,selectedCard[key]])), operationName: canonical.operationName, erpUnit: canonical.erpUnit, actualMachineName: canonical.actualMachineName, warnings: [...warnings] };
}
export function usablePrevalidation(row, now = Date.now()) {
 const cached=row.savePrevalidation;
 return Boolean(row.reviewed && cached?.version===1 && cached.validatedBy && cached.fingerprint===validationFingerprint(row) && Number.isFinite(new Date(cached.validatedAt).getTime()) && now-new Date(cached.validatedAt).getTime()>=0 && now-new Date(cached.validatedAt).getTime()<60000);
}
