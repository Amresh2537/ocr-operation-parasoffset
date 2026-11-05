import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('background results recheck current workspace grants on every poll, including revocation and legacy records', async () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const record = { _id: id, owner: '7', workspace: 'pdf', status: 'FINISHED', httpStatus: 200, result: { rows: ['private extracted rows'] } };
  const db = memorySaveDb({ workspace_operations: [record] });
  let access = { enabled: true, admin: false, modes: ['pdf'] }, owner = 7, accessReads = 0;
  const services = {
    database: async () => db, requireErpSession: async () => ({ user: { userId: owner } }),
    workspaceAccess: async () => { accessReads++; return access; },
  };
  const { GET } = await applicationModule('src/app/api/operations/[id]/route.js', services,
    new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/workspace-access.mjs']));
  const poll = () => GET(new Request(`http://local/api/operations/${id}`), { params: Promise.resolve({ id }) });
  assert.equal((await poll()).status, 200);
  access = { enabled: true, admin: false, modes: ['plates'] };
  const revoked = await poll();
  assert.equal(revoked.status, 403);
  assert.doesNotMatch(await revoked.text(), /private extracted/);
  access = { enabled: false, admin: true, modes: ['pdf'] };
  assert.equal((await poll()).status, 403);
  access = { enabled: true, admin: false, modes: ['pdf'] };
  assert.equal((await poll()).status, 200);
  owner = 8;
  assert.equal((await poll()).status, 404, 'Another user cannot read the receipt');
  owner = 7;
  record.workspace = undefined;
  assert.equal((await poll()).status, 403, 'Legacy records cannot bypass workspace isolation');
  access = { enabled: true, admin: true, modes: ['pdf'] };
  assert.equal((await poll()).status, 200);
  assert.equal(accessReads, 7, 'Grants are not cached between polls');
});
