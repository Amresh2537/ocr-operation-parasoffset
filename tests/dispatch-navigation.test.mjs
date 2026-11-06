import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchViewPaths, dispatchViewForPath } from '../src/lib/dispatch-navigation.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('all eight dispatch sections have unique bookmarkable paths and refresh resolves the same view', () => {
  assert.equal(new Set(Object.values(dispatchViewPaths)).size, 8);
  for (const [view, path] of Object.entries(dispatchViewPaths)) {
    assert.match(path, /^\/dispatch\/[a-z-]+$/);
    assert.equal(dispatchViewForPath(path), view);
    assert.equal(dispatchViewForPath(`${path}/`), view);
  }
  assert.equal(dispatchViewForPath('/dispatch'), 'daily');
});

test('dispatch deep links validate slugs and keep admin sections restricted', async () => {
  let admin = false;
  const services = {
    erpSession: async () => ({ user: { userId: 7 } }), isErpAdminSession: async () => admin,
    notFound: () => { throw Object.assign(Error('Not found'), { status: 404 }); },
    redirect: location => { throw Object.assign(Error('Redirect'), { location }); },
  };
  const { default: page } = await applicationModule('src/app/dispatch/[view]/page.js', services, new Set(['next/navigation', 'src/lib/erp.js']));
  for (const [view, path] of Object.entries(dispatchViewPaths)) {
    const render = () => page({ params: Promise.resolve({ view: path.split('/').at(-1) }) });
    if (['setup', 'fetch-history'].includes(view)) await assert.rejects(render(), error => error.location === dispatchViewPaths.daily);
    else assert.equal(await render(), null);
  }
  admin = true;
  assert.equal(await page({ params: Promise.resolve({ view: 'connections' }) }), null);
  assert.equal(await page({ params: Promise.resolve({ view: 'fetch-history' }) }), null);
  await assert.rejects(page({ params: Promise.resolve({ view: 'unknown' }) }), error => error.status === 404);
});
