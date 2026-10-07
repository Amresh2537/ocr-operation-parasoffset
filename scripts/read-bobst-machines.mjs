// Read-only machine inventory. Never print credentials, response bodies or upstream errors.
process.loadEnvFile('.env.local');
const key = process.env.ERP_SCHEDULE_API_KEY;
if (!key) { console.log('unverified: ERP schedule key unavailable'); process.exitCode = 1; }
else {
  try {
    const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
    const response = await fetch(`${base}/api/schedule/machines`, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${key}` }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (response.status !== 200) { console.log(`unverified: machine inventory HTTP ${response.status}`); process.exitCode = 1; }
    else {
      const machines = await response.json();
      if (!Array.isArray(machines)) throw new Error('shape');
      const matches = machines.filter(machine => /bobst/i.test(String(machine.name || ''))).map(machine => ({ id: machine.id, name: machine.name }));
      console.log(JSON.stringify({ verifiedAt: new Date().toISOString(), method: 'GET', matchingName: 'bobst', count: matches.length, machines: matches }, null, 2));
    }
  } catch { console.log('unverified: machine inventory network/response unavailable'); process.exitCode = 1; }
}
