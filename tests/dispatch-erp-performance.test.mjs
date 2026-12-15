import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const { listDispatchTransactions, verifyDispatchPayloads, lookupCandidatesForLine, findFmsEntries, recordDispatchPayloads } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());

function credentials(t) {
  const before = process.env.ERP_AUTH_SERVICE_KEY;
  process.env.ERP_AUTH_SERVICE_KEY = 'mock-service-key';
  t.after(() => { if (before === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = before; });
}

test('ERP HTML errors show a readable HTTP message and keep write outcomes uncertain without replay', async t => {
  credentials(t);
  const enabled = process.env.DISPATCH_WRITE_ENABLED;
  const mode = process.env.DISPATCH_WRITE_MODE;
  process.env.DISPATCH_WRITE_ENABLED = 'true';
  process.env.DISPATCH_WRITE_MODE = 'service';
  t.after(() => {
    if (enabled === undefined) delete process.env.DISPATCH_WRITE_ENABLED; else process.env.DISPATCH_WRITE_ENABLED = enabled;
    if (mode === undefined) delete process.env.DISPATCH_WRITE_MODE; else process.env.DISPATCH_WRITE_MODE = mode;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response('<html><title>500 Server Error</title><body>Upstream failure</body></html>', { status: 500 });
  });
  await assert.rejects(listDispatchTransactions({ challanNo: 'html-error' }), error =>
    error.message === 'Dispatch ERP returned HTTP 500.' && error.code === 'DISPATCH_HTTP_500' && error.unknownOutcome === false);
  const { patchDispatchTransaction } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  await assert.rejects(patchDispatchTransaction(4451, { invoiceNo: '2819/2026-27' }), error =>
    error.message === 'Dispatch ERP returned HTTP 500.' && error.status === 500 && error.unknownOutcome === true);
  assert.equal(calls, 2, 'Each explicit operation sends one request; errors do not replay writes');
});

test('overlapping identical ERP reads share a request but later verification reads fresh data', async t => {
  credentials(t);
  let release, started, calls = 0;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    started();
    await gate;
    return Response.json({ data: [{ id: calls }] });
  });
  const first = listDispatchTransactions({ challanNo: '100' });
  await waiting;
  const second = listDispatchTransactions({ challanNo: '100' });
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await first, await second);
  assert.equal((await listDispatchTransactions({ challanNo: '100' }))[0].id, 2);
});

test('failed shared ERP reads are cleared for retry', async t => {
  credentials(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('Disconnected');
    return Response.json({ data: [] });
  });
  await assert.rejects(listDispatchTransactions({ challanNo: 'retry' }), /could not be reached/);
  assert.deepEqual(await listDispatchTransactions({ challanNo: 'retry' }), []);
  assert.equal(calls, 2);
});

test('a report deadline cancels only its own ERP read and is not serialized as a query filter', async t => {
  credentials(t);
  let started;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).searchParams.has('signal'), false);
    started = true;
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
  });
  const controller = new AbortController();
  const pending = listDispatchTransactions({ fromDate: '2026-04-01' }, { signal: controller.signal });
  assert.ok(started);
  controller.abort();
  await assert.rejects(pending, error => error.code === 'DISPATCH_TIMEOUT');
});

test('multi-item voucher verification reads each challan once per verification pass', async t => {
  credentials(t);
  const payloads = [1, 2, 3].map(jobCardNo => ({ challanNo: '100', invoiceNo: 'INV/1', jobCardNo, itemName: `Book ${jobCardNo}`, dispatchQty: '10' }));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: payloads }); });
  assert.equal((await verifyDispatchPayloads(payloads)).complete, true);
  assert.equal(calls, 1);
  await verifyDispatchPayloads(payloads);
  assert.equal(calls, 2, 'Post-write verification cannot reuse a pre-write response');
});

test('independent ERP candidate reads start together rather than serially', async t => {
  credentials(t);
  const started = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url);
    started.push(parsed.pathname + parsed.search);
    await gate;
    return Response.json(parsed.pathname.includes('job-cards') ? [{ jobCardNumber: 900, clientName: 'School' }]
      : parsed.pathname.includes('fms-service') ? [] : { data: [] });
  });
  const lookup = lookupCandidatesForLine({ jobReference: '900', serialReference: '101', partyName: 'School', voucherDate: '2026-04-01' });
  try {
    assert.equal(started.length, 2, 'Required serial evidence and job orders start together; display metadata is deferred');
  } finally { release(); }
  assert.deepEqual((await lookup).orders, []);
});

test('a targeted job match avoids downloading every order for the client', async t => {
  credentials(t);
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url); paths.push(parsed.pathname + parsed.search);
    return Response.json(parsed.pathname.includes('job-cards') ? [{ jobCardNumber: 900 }]
      : parsed.pathname.includes('fms-service') ? [] : { data: [{ id: 1, jobCardNo: 900 }] });
  });
  assert.equal((await lookupCandidatesForLine({ jobReference: '900', partyName: 'School' })).orders.length, 1);
  assert.equal(paths.some(path => path.includes('partyName=')), false);
  assert.equal(paths.some(path => path.includes('fms-service') || path.includes('job-cards')), false);
});

test('dispatch JOB orders do not depend on an absent FMS record or job-card metadata', async t => {
  credentials(t);
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path.includes('fms-service') || path.includes('job-cards')) return Response.json({ error: 'Job not found' }, { status: 404 });
    return Response.json({ data: [{ id: 1, jobCardNo: 900, itemName: 'Science 8', pendingQty: '100' }] });
  });
  assert.equal((await lookupCandidatesForLine({ jobReference: '900', partyName: 'School' })).orders[0].id, 1);
  await assert.rejects(lookupCandidatesForLine({ jobReference: '900', serialReference: '101', partyName: 'School' }), /Job not found/,
    'A printed serial must still be checked against FMS');
});

test('an empty targeted job lookup still falls back to client orders', async t => {
  credentials(t);
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url);
    return Response.json(parsed.pathname.includes('job-cards') ? [{ jobCardNumber: 900 }]
      : parsed.pathname.includes('fms-service') ? [] : { data: parsed.searchParams.has('partyName') ? [{ id: 1, jobCardNo: 900 }] : [] });
  });
  assert.equal((await lookupCandidatesForLine({ jobReference: '900', partyName: 'School' })).orders[0].id, 1);
});

test('client spelling/location alternatives are combined even if the full label returns older orders', async t => {
  credentials(t);
  const labels = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const party = new URL(url).searchParams.get('partyName'); labels.push(party);
    return Response.json({ data: [{ id: party.includes(',') ? 1 : party.includes('Books') ? 3 : 2, jobCardNo: 900 }] });
  });
  const result = await lookupCandidatesForLine({ partyName: 'Om Book International, Delhi' });
  assert.deepEqual(new Set(result.orders.map(order => order.id)), new Set([1, 2, 3]));
  assert.ok(labels.includes('Om Book International'));
  assert.ok(labels.includes('Om Books International'));
  assert.ok(labels.includes('Om Book International, Delhi'));
});

test('malformed and incomplete paginated transaction responses fail closed instead of proving absence', async t => {
  credentials(t);
  for (const body of [{ error: 'Invalid response' }, { data: null }, { data: [], total: 2 }]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json(body));
    await assert.rejects(listDispatchTransactions({ challanNo: 'malformed' }), /invalid|incomplete/i);
    t.mock.restoreAll();
  }
});

test('hitting the ERP pagination limit cannot silently return a partial ledger', async t => {
  credentials(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 1 }], total: 21 }));
  await assert.rejects(listDispatchTransactions({ pageSize: 1 }), /limit|incomplete/i);
});

test('an ERP that repeats pages cannot make a partial ledger look complete', async t => {
  credentials(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: [{ id: 1 }], total: 2 }); });
  await assert.rejects(listDispatchTransactions({ pageSize: 1 }), /repeated/);
  assert.equal(calls, 2);
});

test('background ERP reads recover a changing total with one complete fresh scan', async t => {
  credentials(t);
  const pages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const page = Number(new URL(url).searchParams.get('page'));
    pages.push(page);
    return Response.json({ data: [{ id: page }], page, total: pages.length === 1 ? 2 : 3 });
  });
  assert.deepEqual((await listDispatchTransactions({ pageSize: 1 })).map(row => row.id), [1, 2, 3]);
  assert.deepEqual(pages, [1, 2, 1, 2, 3]);
});

test('persistently changing totals remain held after one fresh retry', async t => {
  credentials(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    const page = Number(new URL(url).searchParams.get('page'));
    return Response.json({ data: [{ id: page }], page, total: page === 1 ? 2 : 3 });
  });
  await assert.rejects(listDispatchTransactions({ pageSize: 1 }), error =>
    error.code === 'ERP_LIST_INCOMPLETE' && error.paginationRetried === true);
  assert.equal(calls, 4);
});

test('changed totals, wrong pages, duplicate IDs and inconsistent row counts fail closed', async t => {
  credentials(t);
  let responses;
  t.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()));
  for (responses of [
    [{ data: [{ id: 1 }], total: 2 }, { data: [{ id: 2 }], total: 3 }],
    [{ data: [{ id: 1 }], total: 2, page: 2 }],
    [{ data: [{ id: 1 }, { id: 1 }] }],
    [{ data: [{ id: 1 }], total: 0 }],
    [{ data: [{ id: 1 }], total: true }],
  ]) await assert.rejects(listDispatchTransactions({ pageSize: 1 }));
});

test('serial lookup continues to the next page when FMS omits its total', async t => {
  credentials(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: ++calls === 1
    ? Array.from({ length: 500 }, (_, index) => ({ serialNumber: index + 1 })) : [{ serialNumber: 9999, jobNo: 900 }] }));
  const rows = await findFmsEntries({ serialNumber: '9999', voucherDate: '2031-04-01' });
  assert.equal(rows[0]?.jobNo, 900);
  assert.equal(calls, 2);
});

function dateRecoveryMock(year, calls, mode = '') {
  const all = Array.from({ length: 501 }, (_, i) => ({ id: i + 1, serialNumber: i === 500 ? 9999 : i + 1,
    jobNo: 900, date: i < 250 ? year + '-05-01' : year + '-11-01' }));
  if (mode === 'duplicate') all[500].id = 1;
  return async url => {
    const q = new URL(url).searchParams, from = q.get('fyStart'), to = q.get('fyEnd');
    const page = Number(q.get('page')), size = Number(q.get('pageSize'));
    calls.push({ from, to, page, size });
    const full = from === year + '-04-01' && to === (year + 1) + '-03-31';
    const rows = all.filter(row => row.date >= from && row.date <= to);
    let total = rows.length;
    if (mode === 'changed' && full && size === 1) total++;
    let data = full && page === 2 ? all.slice(499) : rows.slice(0, size);
    if (mode === 'incomplete' && !full && rows.length) data = data.slice(1);
    if (mode === 'ignored') { total = all.length; data = all.slice(0, size); }
    return Response.json({ data, total, page, pageSize: size });
  };
}

test('unstable FMS pages recover through complete disjoint date ranges and cache only the complete year', async t => {
  credentials(t); const calls = [];
  t.mock.method(globalThis, 'fetch', dateRecoveryMock(2035, calls));
  const filter = { serialNumber: '9999', voucherDate: '2035-04-01' };
  assert.equal((await findFmsEntries(filter))[0].id, 501);
  assert.equal(calls.length, 6);
  assert.ok(calls.some(call => call.from !== '2035-04-01'));
  assert.equal(calls.at(-1).size, 1, 'recheck year total after collecting every range');
  await findFmsEntries(filter);
  assert.equal(calls.length, 6);
  assert.deepEqual(await findFmsEntries({ ...filter, serialNumber: '8888' }), []);
});

test('FMS overlap recovery remains bounded and never caches an incomplete year', async t => {
  credentials(t); let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: [{ id: 1 }], total: 2 }); });
  for (let i = 1; i <= 2; i++) {
    await assert.rejects(findFmsEntries({ serialNumber: '9999', voucherDate: '2036-04-01' }), error => error.code === 'ERP_LIST_INCOMPLETE');
    assert.equal(calls, i * 3);
  }
});

for (const [index, mode] of ['duplicate', 'changed', 'incomplete', 'ignored'].entries()) {
  test('FMS date recovery rejects ' + mode + ' ranges without accepting or caching a partial result', async t => {
    credentials(t); const calls = [], year = 2040 + index;
    t.mock.method(globalThis, 'fetch', dateRecoveryMock(year, calls, mode));
    const filter = { serialNumber: '9999', voucherDate: year + '-04-01' };
    await assert.rejects(findFmsEntries(filter), error => error.code === 'ERP_LIST_INCOMPLETE');
    const before = calls.length;
    assert.ok(before <= 66, 'date recovery must stay bounded');
    await assert.rejects(findFmsEntries(filter), error => error.code === 'ERP_LIST_INCOMPLETE');
    assert.ok(calls.length > before, 'a failed scan must not be cached');
  });
}

test('post-write verification cannot share an unfinished pre-write read', async t => {
  credentials(t);
  const before = { enabled: process.env.DISPATCH_WRITE_ENABLED, mode: process.env.ERP_DISPATCH_WRITE_MODE };
  process.env.DISPATCH_WRITE_ENABLED = 'true'; process.env.ERP_DISPATCH_WRITE_MODE = 'service';
  t.after(() => {
    for (const [key, value] of [['DISPATCH_WRITE_ENABLED', before.enabled], ['ERP_DISPATCH_WRITE_MODE', before.mode]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  let releaseOld, releaseNew, reads = 0;
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  const newGate = new Promise(resolve => { releaseNew = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'POST') return Response.json({ id: 1 });
    const read = ++reads;
    await (read === 1 ? oldGate : newGate);
    return Response.json({ data: read === 1 ? [] : [{ id: 1 }] });
  });
  const old = listDispatchTransactions({ challanNo: 'epoch' });
  await recordDispatchPayloads([{ challanNo: 'epoch', dispatchQty: '1', effectiveQty: '1' }]);
  const fresh = listDispatchTransactions({ challanNo: 'epoch' });
  try {
    assert.equal(reads, 2);
    releaseOld(); await old;
    const overlapping = listDispatchTransactions({ challanNo: 'epoch' });
    assert.equal(reads, 2, 'completion of an old read must not evict the new in-flight request');
    releaseNew();
    assert.deepEqual(await fresh, [{ id: 1 }]);
    await overlapping;
  } finally { releaseOld(); releaseNew(); await Promise.all([old, fresh]); }
});

test('verification cannot count the same ERP transaction twice for repeated physical payloads', async t => {
  credentials(t);
  const value = { challanNo: '110', jobCardNo: 900, itemName: 'History 6', dispatchQty: '100' };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ ...value, id: 7 }] }));
  const result = await verifyDispatchPayloads([value, { ...value }]);
  assert.equal(result.complete, false);
  assert.equal(result.verified.length, 1);
  assert.equal(result.missing.length, 1);
});
