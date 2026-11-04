import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

// Local Tally reads use a fresh direct HTTP connection, independent of fetch's
// pooling/proxy behavior. Hosted application requests continue to use fetch.
export function requestTally(url, { method = 'POST', body, signal, headers = {} } = {}) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Tally URL must use HTTP or HTTPS.');
  const payload = body == null ? null : Buffer.from(body, 'utf8');
  const info = { connected: false, status: null, bytes: 0 };
  return new Promise((resolve, reject) => {
    const client = target.protocol === 'https:' ? https : http;
    const request = client.request(target, {
      method, signal, agent: false,
      headers: { ...headers, Connection: 'close', ...(payload ? { 'Content-Length': payload.length } : {}) },
    }, response => {
      info.status = response.statusCode;
      response.on('data', chunk => { info.bytes += chunk.length; });
      try {
        const responseHeaders = new Headers();
        for (const [name, values] of Object.entries(response.headers)) {
          for (const value of Array.isArray(values) ? values : values == null ? [] : [values]) responseHeaders.append(name, value);
        }
        const noBody = [204, 205, 304].includes(response.statusCode);
        const result = new Response(noBody ? null : Readable.toWeb(response), { status: response.statusCode, headers: responseHeaders });
        if (noBody) response.resume();
        result.tallyReadInfo = info;
        resolve(result);
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.once('socket', socket => socket.once('connect', () => { info.connected = true; }));
    request.once('error', error => { error.tallyReadInfo = info; reject(error); });
    request.end(payload);
  });
}

// Explicit I/O boundary lets parser tests substitute a transport, while the
// packaged bridge always defaults to the native client above.
export const tallyTransport = { request: requestTally };
