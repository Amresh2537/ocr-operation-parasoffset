import './lib/server-runtime.mjs';
const base = process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL;
for (const clientName of ['ALL INDIA S S JAIN CONFERENCE', 'IDEACRAFT EVENTURES PVT LTD (GURGAON)']) {
  const response = await fetch(new URL(`/api/dispatch/all-items?${new URLSearchParams({ clientName })}`, base), {
    headers: { 'x-service-key': process.env.ERP_AUTH_SERVICE_KEY }, signal: AbortSignal.timeout(25000), redirect: 'manual',
  });
  const data = await response.json();
  console.log(JSON.stringify({ clientName, status: response.status, rows: Array.isArray(data) ? data.filter(row => [1636,1709,1646].includes(Number(row.job_card_number ?? row.jobCardNo))) : data }));
}
