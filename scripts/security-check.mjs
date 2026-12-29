import { readdir, readFile, lstat } from 'node:fs/promises';
import { resolve, relative, extname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Static checks only. Never import or execute the files being inspected.
const knownIndicators = [
  ['FbSlJCb', 'AsfZotAy'].join(''), ['QrYdodj', 'TBYUkOJy'].join(''),
  ['cAtnZID', 'midnhZsBV'].join(''), ['IIBIJ$', 'RFmN'].join(''),
  ['IFf$qzpt_', 'vSeFanpnqSUzDsC'].join(''),
];
const extensions = new Set(['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.html', '.css', '.sh', '.cmd', '.bat', '.ps1', '.yml', '.yaml', '.map']);

export async function inspectProject(root, { dependencies = false } = {}) {
  root = resolve(root);
  const issues = [], skipped = { symlinks: 0, oversized: 0 };
  let scannedFiles = 0;
  for (const name of ['init', 'config.bat']) {
    try {
      await lstat(resolve(root, name));
      issues.push({ file: name, reason: 'Previously used infection entry point has reappeared; inspect before running.' });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name), file = relative(root, path);
      if (entry.name === '.git' || entry.name.startsWith('.env') || entry.name === '.vercel') continue;
      if (!dependencies && ['node_modules', '.next'].includes(entry.name)) continue;
      if (entry.isSymbolicLink()) { skipped.symlinks++; continue; }
      if (entry.isDirectory()) { await visit(path); continue; }
      if (!entry.isFile() || !extensions.has(extname(entry.name).toLowerCase())) continue;
      if ((await lstat(path)).size > 25_000_000) { skipped.oversized++; continue; }
      const source = await readFile(path, 'utf8');
      scannedFiles++;
      if (knownIndicators.some(indicator => source.includes(indicator))) {
        issues.push({ file, reason: 'Known obfuscated startup-loader signature.' });
      } else if (/while\s*\(\s*!!\s*\[\s*\]\s*\)/.test(source)
        && /parseInt\(|parseFloat\(/.test(source)) {
        issues.push({ file, reason: 'Obfuscated string-table loader pattern requires review.' });
      }
    }
  }
  await visit(root);
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  for (const [name, expected] of Object.entries({ dev: 'next dev', build: 'next build --webpack', start: 'next start' })) {
    if (pkg.scripts?.[name] !== expected) issues.push({ file: 'package.json', reason: `Unexpected ${name} command; review before running npm ${name}.` });
  }
  for (const name of ['preinstall', 'install', 'postinstall', 'prepare', 'predev', 'prebuild', 'prestart']) {
    if (pkg.scripts?.[name]) issues.push({ file: 'package.json', reason: `New lifecycle hook ${name} requires review.` });
  }
  return { scannedFiles, skipped, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await inspectProject(fileURLToPath(new URL('..', import.meta.url)), { dependencies: process.argv.includes('--dependencies') });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.issues.length ? 1 : 0;
  } catch (error) {
    console.error(`Security scan failed (${error.code || error.name}); no clean result can be claimed.`);
    process.exitCode = 1;
  }
}
