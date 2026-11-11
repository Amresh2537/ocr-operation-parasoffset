import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const prefix = '~dispatch-gzip-v1:';
const maxBytes = 8 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const plain = value => value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export function expandDispatchXml(value) {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return value;
  const match = /^~dispatch-gzip-v1:(\d+):([a-f0-9]{64}):([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match || Number(match[1]) > maxBytes) throw new Error('Invalid compressed dispatch source.');
  const buffer = gunzipSync(Buffer.from(match[3], 'base64'), { maxOutputLength: maxBytes });
  if (buffer.length !== Number(match[1]) || hash(buffer) !== match[2]) throw new Error('Dispatch source checksum failed.');
  return buffer.toString('utf8');
}

export function compressDispatchXml(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith(prefix)) { expandDispatchXml(value); return value; }
  const buffer = Buffer.from(value, 'utf8');
  if (buffer.length < 1024 || buffer.length > maxBytes || buffer.toString('utf8') !== value) return value;
  const packed = `${prefix}${buffer.length}:${hash(buffer)}:${gzipSync(buffer).toString('base64')}`;
  if (Buffer.byteLength(packed) >= buffer.length) return value;
  if (expandDispatchXml(packed) !== value) throw new Error('Dispatch compression round-trip failed.');
  return packed;
}

function transform(value, convert, key = '') {
  if (key === 'tallyXml') return convert(value);
  if (Array.isArray(value)) return value.map(item => transform(item, convert));
  if (!plain(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, transform(item, convert, name)]));
}

export const compressDispatchSources = value => transform(value, compressDispatchXml);
export const expandDispatchSources = value => transform(value, expandDispatchXml);
// Deploy compatible readers before enabling writes in a later deployment.
export const dispatchCompressionEnabled = () => process.env.DISPATCH_SOURCE_COMPRESSION === 'gzip-v1';
export const storeDispatchSources = value => dispatchCompressionEnabled() ? compressDispatchSources(value) : value;
