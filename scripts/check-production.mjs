import { MongoClient } from 'mongodb';
import { sessionSecret } from '../src/lib/session-secret.mjs';
import { canonicalIndianPhone } from '../src/lib/phone.mjs';

process.env.NODE_ENV = 'production';
const failures = [];
for (const name of ['MONGODB_URI', 'ERP_AUTH_SERVICE_KEY', 'ERP_SCHEDULE_API_KEY']) {
  if (!process.env[name]?.trim()) failures.push(`${name} is required.`);
}
try { sessionSecret(); } catch (error) { failures.push(error.message); }
const phones = String(process.env.ERP_ADMIN_PHONES || '').split(',').filter(phone => canonicalIndianPhone(phone));
const ids = String(process.env.ERP_ADMIN_USER_IDS || '').split(',').filter(id => id.trim());
if (!phones.length && !ids.length) failures.push('Configure at least one ERP administrator.');
for (const name of ['ERP_BASE_URL', 'GOOGLE_REDIRECT_URI']) {
  if (!process.env[name]?.trim()) continue;
  try { if (new URL(process.env[name]).protocol !== 'https:') throw Error(); }
  catch { failures.push(`${name} must be a valid HTTPS URL in production.`); }
}
const writeMode = String(process.env.PDF_ERP_WRITE_MODE || '').trim().toLowerCase();
if (writeMode && !['live', 'trial', 'dry-run'].includes(writeMode)) failures.push('PDF_ERP_WRITE_MODE is invalid.');
if (process.env.DISPATCH_ENABLED === 'true') {
  for (const name of ['TALLY_BRIDGE_TOKEN', 'TALLY_COMPANY_NAME']) {
    if (!process.env[name]?.trim()) failures.push(`${name} is required when dispatch is enabled.`);
  }
}
if ((process.env.PDF_AUTOMATION_ENABLED === 'true' || process.env.PLATE_AUTOMATION_ENABLED === 'true') && (process.env.CRON_SECRET || '').length < 32) {
  failures.push('Background PDF/plate automation requires a CRON_SECRET of at least 32 characters.');
}
if (!failures.length) {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const hello = await client.db().command({ hello: 1 });
    if (!hello.setName && hello.msg !== 'isdbgrid') failures.push('MongoDB must be a replica set or sharded cluster for extraction transactions.');
    await client.db(process.env.MONGODB_DB || 'paras_pdf_extraction').command({ ping: 1 });
  } catch { failures.push('MongoDB connectivity check failed; verify access and credentials.'); }
  finally { await client.close(); }
}
if (failures.length) {
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`Production configuration and MongoDB checks passed. PDF writes: ${writeMode === 'live' ? 'enabled' : 'disabled'}.`);
}
