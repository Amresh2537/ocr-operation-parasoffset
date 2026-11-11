import { createHash } from 'node:crypto';
import { compressDispatchXml, expandDispatchXml } from './dispatch-source-compression.mjs';

export function dispatchCompressionRestore(record) {
  const keys = Object.keys(record.original || {});
  if (!keys.length || keys.length !== Object.keys(record.compressed || {}).length
    || keys.some(key => !/(^|\.)tallyXml$/.test(key) || key.split('.').some(part => part.startsWith('$'))
      || record.compressed[key] === record.original[key] || expandDispatchXml(record.compressed[key]) !== record.original[key])) {
    throw new Error('Invalid compression rollback record.');
  }
  return { filter: { _id: record._id, ...record.compressed }, update: { $set: record.original } };
}

export function dispatchCompressionUpdate(document) {
  const set = {}, original = {};
  function visit(value, parts = []) {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
    for (const [key, item] of Object.entries(value)) {
      const path = [...parts, key];
      if (key === 'tallyXml') {
        const packed = compressDispatchXml(item);
        if (packed !== item) {
          if (path.some(part => part.includes('.') || part.startsWith('$'))) throw new Error('Unsafe dispatch source field path.');
          set[path.join('.')] = packed; original[path.join('.')] = item;
        }
      } else visit(item, path);
    }
  }
  visit(document);
  return Object.keys(set).length ? { filter: { _id: document._id, ...original }, update: { $set: set }, original } : null;
}

export async function assertDispatchCompressionReader(base, { token, database, fetcher = fetch } = {}) {
  const url = new URL('/api/dispatch/bridge/storage', base);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('Compression reader requires HTTPS.');
  if (!token) throw new Error('Tally bridge token is required to verify the reader.');
  const response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Compression reader is not ready (HTTP ${response.status}). No database writes are allowed.`);
  const body = await response.json();
  const sample = `<VOUCHER>${'<SOURCE>compression readiness</SOURCE>'.repeat(100)}</VOUCHER>`;
  const proof = createHash('sha256').update(sample).digest('hex');
  if (body.format !== 'dispatch-gzip-v1' || body.database !== database || body.proof !== proof || body.writersEnabled !== true) {
    throw new Error('Deploy and enable compatible dispatch readers/writers before migration. No database writes are allowed.');
  }
  return body;
}
