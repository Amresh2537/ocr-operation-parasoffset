import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';

const root = new URL('../../', import.meta.url);
registerHooks({ resolve(specifier, context, next) {
  // This CLI executes server code in Node; the marker has no runtime services.
  if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
  if (specifier.startsWith('@/') || specifier.startsWith('.')) {
    const url = specifier.startsWith('@/') ? new URL(`src/${specifier.slice(2)}`, root) : new URL(specifier, context.parentURL);
    if (url.protocol === 'file:' && !/\.[a-z]+$/i.test(url.pathname)) {
      for (const extension of ['.js', '.mjs']) if (existsSync(fileURLToPath(url) + extension)) {
        return { url: pathToFileURL(fileURLToPath(url) + extension).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
} });

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);




const {listDispatchTransactions}=await import('../../src/lib/dispatch-erp-client.js');
try{const tx=await listDispatchTransactions();const diag=JSON.parse(await readFile('output/verified-sales-posting/order-diagnosis.json','utf8'));const rows=diag.rows.map(r=>({voucher:r.voucherNumber,job:r.jobReference,serial:r.serialReference,qty:r.quantity,date:r.voucherDate,party:r.partyName,item:r.itemName,description:r.description,challan:r.challanNo,type:r.voucherTypeName,jobQtyTransactions:tx.filter(t=>Number(t.jobCardNo)===Number(r.jobReference)&&Number(t.dispatchQty)===Number(r.quantity)),invoiceTransactions:tx.filter(t=>t.invoiceNo===r.voucherNumber),dnTransactions:tx.filter(t=>t.dnNo===r.voucherNumber)}));await writeFile('output/verified-sales-posting/ledger-diagnosis.json',JSON.stringify({at:new Date(),readOnly:true,total:tx.length,transactions:tx,rows},null,2),{mode:0o600});const blocked=JSON.parse(await readFile('output/verified-sales-posting/inspect-result.json','utf8')).sourceBlocked;const accounting=blocked.filter(r=>r.quantity==null);console.log(JSON.stringify({accountingRows:accounting.length,accountingInvoicesInErp:accounting.filter(r=>r.voucher&&tx.some(t=>t.invoiceNo===r.voucher)).length}));console.log(JSON.stringify({transactions:tx.length,jobQtyMatches:rows.filter(r=>r.jobQtyTransactions.length).length,invoiceMatches:rows.filter(r=>r.invoiceTransactions.length).length,dnMatches:rows.filter(r=>r.dnTransactions.length).length,examples:rows.filter(r=>r.jobQtyTransactions.length).slice(0,5)}));}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}
