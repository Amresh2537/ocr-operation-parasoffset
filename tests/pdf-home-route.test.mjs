import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('the PDF workspace root redirects to its overview', async () => {
  const { default: page } = await applicationModule('src/app/pdf/page.js', {
    redirect: path => { throw new Error(`redirect:${path}`); },
  }, new Set(['next/navigation']));
  assert.throws(() => page(), /redirect:\/pdf\/overview/);
});
