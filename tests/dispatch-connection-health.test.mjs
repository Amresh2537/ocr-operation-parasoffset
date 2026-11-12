import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchLastContact } from '../src/lib/dispatch-connection-health.mjs';
import { fetchConnectionStatus } from '../src/lib/dispatch-fetch-history.mjs';
test('a fresh upload is contact even when the last bridge attempt is old or missing', () => {
  const now = Date.parse('2026-11-12T10:00:00Z');
  const connection = { lastAttemptAt: '2026-11-11T10:00:00Z', lastSuccessfulSyncAt: '2026-11-12T09:59:00Z' };
  assert.equal(dispatchLastContact(connection), Date.parse(connection.lastSuccessfulSyncAt));
  assert.equal(fetchConnectionStatus(connection, now), 'Recently connected');
  assert.equal(fetchConnectionStatus({ ...connection, bridgeHealth: 'FAILED' }, now), 'Connected — sync needs attention');
  assert.equal(fetchConnectionStatus({ updatedAt: 'invalid', lastAttemptAt: connection.lastSuccessfulSyncAt }, now), 'Recently connected');
  assert.equal(fetchConnectionStatus({}, now), 'Offline / no recent contact');
});
