import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
const base = process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL;
const html = await (await fetch(base, { signal: AbortSignal.timeout(20000) })).text();
const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map(match => new URL(match[1], base));
await mkdir('output/dispatch-screen-20261205', { recursive: true });
for (const [index, url] of scripts.entries()) {
  if (url.origin !== new URL(base).origin) continue;
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const code = await response.text();
  await writeFile(`output/dispatch-screen-20261205/erp-ui-${index}.js`, code);
  const terms = ['/api/dispatch/record', 'isAdhoc:', 'dispatch-service/transactions', '/map', '/api/dispatch/'];
  for (const term of terms) {
    let start = -1, count = 0;
    while ((start = code.indexOf(term, start + 1)) !== -1 && count++ < 15) console.log(JSON.stringify({ asset: index, term, code: code.slice(Math.max(0, start - 350), start + 650) }));
  }
}
