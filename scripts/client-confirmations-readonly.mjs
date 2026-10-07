// ERP GET and Mongo find only. Never imports the app DB initializer or writes rows.
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';
process.loadEnvFile('.env.local');
const report = { checkedAt: new Date().toISOString(), scope: 'ERP GET; Mongo alias collections read-only. JC779 qty1530 entry not read or mutated.', mapping: 'unverified' };
const secrets = [process.env.ERP_SCHEDULE_API_KEY, process.env.ERP_AUTH_SERVICE_KEY, process.env.OPENAI_API_KEY].filter(Boolean);
const clean = value => {
 let text = String(value ?? '');
 for (const key of secrets) text = text.split(key).join('[REDACTED]');
 return text.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]');
};
const pick = (value, fields) => Object.fromEntries(fields.filter(field => value?.[field] !== undefined).map(field => [field, typeof value[field] === 'string' ? clean(value[field]) : value[field]]));
const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
async function read(path) {
 if (!process.env.ERP_SCHEDULE_API_KEY) throw Error('unavailable');
 const response = await fetch(base + path, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${process.env.ERP_SCHEDULE_API_KEY}` }, redirect: 'manual', signal: AbortSignal.timeout(25000) });
 if (response.status !== 200) throw Error('unavailable');
 return response.json();
}
try {
 const [inventory, jc, detailLudo, detailBingo, machines] = await Promise.all([
  read('/api/schedule/operations?status=all'), read('/api/schedule/operations?status=all&jobCardNumber=779'),
  read('/api/schedule/operations/13732'), read('/api/schedule/operations/13735'), read('/api/schedule/machines'),
 ]);
 if (!Array.isArray(inventory) || !Array.isArray(jc) || !Array.isArray(machines)) throw Error('shape');
 report.exactOperationNames = [...new Set(inventory.map(op => String(op.operationName || '')).filter(name => /scodi[xs]|scodex|spot.*u[. ]*v/i.test(name)))].sort();
 report.exactNamesVerified = report.exactOperationNames.includes('SCODIX') && report.exactOperationNames.includes('SPOT UV');
 const quantities = object => Object.fromEntries(Object.entries(object || {}).filter(([key,value]) => /qty|quantity|planned/i.test(key) && (typeof value === 'number' || (typeof value === 'string' && /^[0-9.]+$/.test(value)) || value === null)));
 const fields = ['operationKey','operationId','operationName','jobCardNumber','jobName','component','itemName','machineId','machineName','unit','status','plannedQty','workedQty','completedQty','pendingQty','quantity'];
 report.jc779 = jc.filter(op => [13732,13735].includes(Number(op.operationKey || op.operationId))).map(op => ({ ...pick(op, fields), ...quantities(op) }));
 report.details = [detailLudo, detailBingo].map((detail, index) => ({ ...pick(detail, fields), ...quantities(detail), scheduleOperationId: [13732,13735][index], plannedQuantityDerived: Number(detail.workedQty) + Number(detail.pendingQty), plannedQuantityStatus: 'unverified: derived from completed + pending unless explicit planned field exists', completionCount: detail.completions?.length ?? 'unverified', completedQtySum: Array.isArray(detail.completions) ? detail.completions.reduce((sum, row) => sum + Number(row.completedQty || 0), 0) : 'unverified' }));
 report.bingo1530Completions = (detailBingo.completions || []).filter(row => String(row.workDate).slice(0,10) === '2026-09-28' && Number(row.completedQty) === 1530).map(row => ({ ...pick(row, ['id','operationId','jobCardNumber','workDate','completedQty','actualMachineId','operator','remarks','shift','createdAt','createdByName','recordedBy']), machineName: clean(machines.find(machine => Number(machine.id) === Number(row.actualMachineId))?.name || 'unverified') }));
 writeFileSync(new URL('../tests/fixtures/jc779-readonly-2026-10-04.json', import.meta.url), JSON.stringify({ checkedAt: report.checkedAt, mapping: 'unverified', operations: report.jc779 }, null, 2) + '\n');
} catch { report.erp = 'unverified: ERP GET unavailable'; }
let client;
try {
 if (!process.env.MONGODB_URI) throw Error('unavailable');
 client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 7000 }); await client.connect();
 const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
 const [rules, legacy, settings] = await Promise.all([
  db.collection('learned_rules').find({ type: 'operation_alias' }, { projection: { _id:1,group:1,party:1,pdf_text:1,erp_target:1,active:1,status:1,revision:1 } }).toArray(),
  db.collection('operation_alias_learning').find({}, { projection: { _id:1,group:1,sourceKey:1,erpName:1,active:1,disabledAt:1 } }).toArray(),
  db.collection('app_settings').findOne({ _id:'workspace-skills' }, { projection: { _id:1,operationAliases:1 } }),
 ]);
 const spot = term => /^spot\s+u\s*v$/.test(String(term || '').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim());
 const scodix = term => /^scodix$/i.test(String(term || '').trim());
 report.conflictingLearnedRules = rules.filter(row => spot(row.pdf_text) && scodix(row.erp_target)).map(row => ({ ...row, _id: String(row._id) }));
 report.conflictingLegacyAliases = legacy.filter(row => spot(row.sourceKey) && scodix(row.erpName)).map(row => ({ ...row, _id: String(row._id) }));
 report.conflictingWorkspaceAliases = String(settings?.operationAliases || '').split(/\r?\n/).filter(line => { const pair=line.split(/\s*(?:=>|=)\s*/);return pair.length===2 && ((spot(pair[0]) && scodix(pair[1])) || (scodix(pair[0]) && spot(pair[1]))); });
} catch { report.aliasInventory = 'unverified: Mongo alias read unavailable'; }
finally { await client?.close(); }
writeFileSync(new URL('../reports/client-confirmations-2026-10-04-readonly.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (report.erp || report.aliasInventory) process.exitCode = 1;
