import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { requestTally } from '../bridge/tally-http.mjs';
import { testTally } from '../bridge/tally.mjs';

async function serverFor(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('native Tally transport sends exact UTF-8 length on fresh direct connections without using fetch', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Tally must not use fetch'); });
  const sockets = new Set(), payload = '<ENVELOPE>पारस &amp; Company</ENVELOPE>';
  const url = await serverFor(t, async (request, response) => {
    sockets.add(request.socket);
    assert.equal(request.headers.connection, 'close');
    assert.equal(Number(request.headers['content-length']), Buffer.byteLength(payload));
    let body = '';
    for await (const chunk of request) body += chunk;
    assert.equal(body, payload);
    response.end('<ENVELOPE><COMPANY><NAME>PARAS</NAME></COMPANY></ENVELOPE>');
  });
  for (let i = 0; i < 2; i++) {
    const response = await requestTally(url, { body: payload });
    assert.match(await response.text(), /<NAME>PARAS/);
    assert.equal(response.tallyReadInfo.connected, true);
    assert.equal(response.tallyReadInfo.status, 200);
    assert.ok(response.tallyReadInfo.bytes > 0);
  }
  assert.equal(sockets.size, 2);
});

test('company test uses real native HTTP and documented NATIVEMETHOD XML, not a browser GET', async t => {
  const url = await serverFor(t, async (request, response) => {
    assert.equal(request.method, 'POST');
    let body = '';
    for await (const chunk of request) body += chunk;
    assert.ok(!body.includes('<FETCH>'));
    for (const field of ['NAME', 'GUID', 'ALTERID']) assert.ok(body.includes(`<NATIVEMETHOD>${field}</NATIVEMETHOD>`));
    response.end('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID><ALTERID>5</ALTERID></COMPANY></ENVELOPE>');
  });
  const result = await testTally({ tallyUrl: url });
  assert.deepEqual(result.companies, [{ name: 'PARAS', guid: 'company', alterId: 5 }]);
});

test('native request aborts a listener that accepts TCP but sends no HTTP headers', async t => {
  let accepted;
  const received = new Promise(resolve => { accepted = resolve; });
  const url = await serverFor(t, () => accepted());
  const controller = new AbortController();
  const pending = requestTally(url, { body: '<ENVELOPE/>', signal: controller.signal });
  const failed = assert.rejects(pending, error => error.code === 'ABORT_ERR' && error.tallyReadInfo.connected && error.tallyReadInfo.bytes === 0 && error.tallyReadInfo.status === null);
  await received;
  controller.abort();
  await failed;
});

test('native response cancellation covers a stalled body after HTTP headers arrive', async t => {
  const url = await serverFor(t, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/xml' });
    response.write('<ENVELOPE>');
  });
  const controller = new AbortController();
  const response = await requestTally(url, { body: '<ENVELOPE/>', signal: controller.signal });
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(Buffer.from(first.value).toString(), '<ENVELOPE>');
  const failed = assert.rejects(reader.read());
  controller.abort();
  await failed;
  assert.equal(response.tallyReadInfo.status, 200);
  assert.ok(response.tallyReadInfo.bytes > 0);
});

test('native transport preserves a large UTF-8 XML body when the caller does not consume immediately', async t => {
  const xml = `<ENVELOPE>${'पारस'.repeat(100_000)}</ENVELOPE>`;
  const url = await serverFor(t, (_request, response) => { response.setHeader('Content-Type', 'text/xml'); response.end(xml); });
  const response = await requestTally(url, { body: '<ENVELOPE/>' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await response.text(), xml);
  assert.equal(response.tallyReadInfo.bytes, Buffer.byteLength(xml));
});

test('empty HTTP responses do not crash the bridge client', async t => {
  const url = await serverFor(t, (_request, response) => { response.writeHead(204); response.end(); });
  const response = await requestTally(url, { body: '<ENVELOPE/>' });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
});
