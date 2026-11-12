import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { dispatchViewPaths } from '../src/lib/dispatch-navigation.mjs';
import { setTimeout as delay } from 'node:timers/promises';

// Exercise the built HTTP/auth boundary without ERP, database or provider writes.
const probe = createServer();
await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const require = createRequire(import.meta.url);
const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
  env: { ...process.env, NODE_ENV: 'production', ERP_SESSION_SECRET: randomBytes(48).toString('base64url'), PDF_ERP_WRITE_MODE: '', DISPATCH_WRITE_ENABLED: 'false' },
  stdio: 'ignore',
});
const exit = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
const origin = `http://127.0.0.1:${port}`;
try {
  let root;
  const started = Date.now();
  while (Date.now() - started < 25_000) {
    if (child.exitCode !== null) throw Error('Production server exited before becoming ready.');
    try { root = await fetch(origin, { signal: AbortSignal.timeout(2000) }); break; }
    catch { await delay(150); }
  }
  assert.ok(root, 'Production server must become ready.');
  assert.equal(root.status, 200);
  assert.equal(root.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(root.headers.get('x-frame-options'), 'DENY');
  assert.equal(root.headers.get('x-powered-by'), null);
  await root.arrayBuffer();
  for (const path of Object.values(dispatchViewPaths)) {
    const page = await fetch(`${origin}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    assert.ok([307, 308].includes(page.status), `Unauthenticated dispatch page must redirect: ${path}`);
    assert.equal(new URL(page.headers.get('location'), origin).pathname, '/');
    await page.arrayBuffer();
  }
  for (const cookie of ['', 'paras_erp_session=forged.token.value']) {
    for (const path of ['/api/imports', '/api/plates/imports', '/api/plates/automation', '/api/dispatch/bridge/status', '/api/dispatch/entries', '/api/dispatch/lines/111111111111111111111111/amendment', '/api/operations/11111111-1111-1111-1111-111111111111']) {
      const response = await fetch(`${origin}${path}`, { method: path.endsWith('/automation') ? 'POST' : 'GET', headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 401);
      assert.match((await response.json()).error, /OTP login required/);
    }
  }
  const crossSite = await fetch(`${origin}/api/erp/auth/send-otp`, {
    method: 'POST', headers: { origin: 'https://attacker.invalid', 'content-type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(3000),
  });
  assert.equal(crossSite.status, 403);
  for (const workspace of ['pdf', 'plates']) {
    const trigger = await fetch(`${origin}/api/automation/${workspace}?stage=process`, { signal: AbortSignal.timeout(3000) });
    assert.equal(trigger.status, 401, 'Background trigger must not bypass authentication');
  }
  console.log('Production HTTP smoke passed: login page, security headers, forged/absent session rejection, and cross-site OTP protection.');
} finally {
  child.kill('SIGTERM');
  const stopped = await Promise.race([exit.then(() => true), delay(5000).then(() => false)]);
  if (!stopped) { child.kill('SIGKILL'); await exit; }
}
