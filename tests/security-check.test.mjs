import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProject } from '../scripts/security-check.mjs';

test('static security check catches reintroduced loaders and startup hooks without executing them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'paras-security-test-'));
  try {
    const scripts = { dev: 'next dev', build: 'next build --webpack', start: 'next start' };
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts }));
    await writeFile(join(root, 'postcss.config.mjs'), 'export default { plugins: {} };');
    assert.equal((await inspectProject(root)).issues.length, 0);
    await writeFile(join(root, 'init'), 'throw new Error("MUST NEVER EXECUTE");');
    await writeFile(join(root, 'postcss.config.mjs'), 'throw new Error("MUST NEVER EXECUTE");\n// ' + ['FbSlJCb', 'AsfZotAy'].join(''));
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { ...scripts, dev: 'node init && next dev', postinstall: 'node init' } }));
    const result = await inspectProject(root);
    assert.ok(result.issues.some(issue => issue.file === 'init'));
    assert.ok(result.issues.some(issue => issue.file === 'postcss.config.mjs'));
    assert.ok(result.issues.some(issue => issue.reason.includes('dev command')));
    assert.ok(result.issues.some(issue => issue.reason.includes('postinstall')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('dependency scan is explicit and credentials and symlinks are not inspected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'paras-security-test-'));
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'next dev', build: 'next build --webpack', start: 'next start' } }));
    const marker = ['QrYdodj', 'TBYUkOJy'].join('');
    await writeFile(join(root, '.env.local'), marker);
    await symlink(join(root, '.env.local'), join(root, 'linked-secret.js'));
    await mkdir(join(root, 'node_modules'));
    await writeFile(join(root, 'node_modules', 'bad.cjs'), marker);
    assert.equal((await inspectProject(root)).issues.length, 0);
    const result = await inspectProject(root, { dependencies: true });
    assert.equal(result.skipped.symlinks, 1);
    assert.deepEqual(result.issues.map(issue => issue.file), ['node_modules/bad.cjs']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
