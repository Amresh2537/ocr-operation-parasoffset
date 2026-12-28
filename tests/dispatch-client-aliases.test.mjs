import test from 'node:test';
import assert from 'node:assert/strict';
import { withClientAliases, parseClientAliases, clientAliasEvidence } from '../src/lib/dispatch-client-aliases.mjs';
import { postingPartyMatches, postingCapacity, postingRuleId } from '../src/lib/dispatch-posting-rules.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const buyer = 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD., DELHI';
const erpBuyer = 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD.';
const aliases = async () => ({ aliases: [erpBuyer, buyer] });

test('candidate lookup retries unavailable aliases and restores them for the surrounding evaluation', async () => {
  const source = { partyName: 'IQRA ENTERPRISES', voucherTypeName: 'GST SALE', voucherNumber: '2951/2026-27',
    voucherDate: '2026-12-22', jobReference: '1254', serialReference: '2489', quantity: 780,
    itemName: 'JD IT (B/W)', linkedDnNos: 'POPL/1559/26-27', rate: 19.5, amount: 15210 };
  const customer = 'KNIT INDIA APAREL PVT LTD (SHEIKH BROTHERS)';
  const order = { id: 2314, jobCardNo: 1254, jobCardId: 1355, partyName: customer,
    itemName: source.itemName, orderQty: 4000, pendingQty: 0 };
  const entry = { id: 16161, jobNo: 1254, jobCardId: 1355, serialNumber: 2489,
    partyName: customer, itemName: source.itemName, qty: 4000, date: '29/09/2026' };
  let calls = 0;
  const load = async () => {
    if (++calls === 1) throw Object.assign(Error('Temporary alias outage'), { code: 'DISPATCH_TIMEOUT' });
    return { canonicalClientName: source.partyName, aliasNames: [customer] };
  };
  await withClientAliases(source.partyName, load, async () => {
    assert.equal(clientAliasEvidence().status, 'unavailable');
    assert.equal(postingPartyMatches(source.partyName, customer), false);
    await withClientAliases(source.partyName, load, () => {
      assert.equal(postingPartyMatches(source.partyName, customer), true);
    });
    assert.equal(clientAliasEvidence().status, 'verified');
    assert.equal(postingPartyMatches(source.partyName, customer), true);
    const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [entry], linkedDnQuantityVerified: true });
    assert.equal(result.outcome, 'READY_TO_POST');
    assert.equal(result.payloads[0].dispatchType, 'Only for Invoice');
    assert.equal(result.payloads[0].effectiveQty, '0');
    assert.equal(Number(result.payloads[0].jobValue), 15210);
    assert.equal(source.partyName, 'IQRA ENTERPRISES');
    const wrongSerial = evaluateDispatchRules({ source: { ...source, serialReference: '2483' },
      orders: [order], jobEntries: [entry], linkedDnQuantityVerified: true });
    assert.equal(wrongSerial.outcome, 'REVIEW_REQUIRED');
    assert.ok(wrongSerial.flags.some(flag => flag.code === 'sno_discrepancy_doc_vs_erp'));
  });
  assert.equal(calls, 2);
  assert.equal(postingPartyMatches(source.partyName, customer), false);
});

test('a failed alias retry or a different buyer cannot grant aliases to the parent operation', async () => {
  const unavailable = async () => { throw Error('Unavailable'); };
  await withClientAliases(buyer, unavailable, async () => {
    await withClientAliases(buyer, unavailable, () => {
      assert.equal(postingPartyMatches(buyer, erpBuyer), false);
    });
    await withClientAliases('Other Buyer', async () => [erpBuyer], () => {
      assert.equal(postingPartyMatches('Other Buyer', erpBuyer), true);
    });
    assert.equal(clientAliasEvidence().status, 'unavailable');
    assert.equal(postingPartyMatches(buyer, erpBuyer), false);
  });
});

test('only API verified names match and original buyer, quantities and rule IDs remain intact', async () => {
  const source = { partyName: buyer, voucherTypeName: 'Delivery Note', voucherNumber: 'DN/1',
    voucherDate: '2026-12-01', jobReference: '840', serialReference: '1821', quantity: 10, itemName: 'Specific Book', challanNo: 'DN/1' };
  const order = { id: 1, jobCardNo: 840, jobCardId: 893, partyName: erpBuyer, itemName: source.itemName, orderQty: 10, pendingQty: 10 };
  const fms = { id: 1, jobNo: 840, serialNumber: 1821, jobCardId: 893, partyName: erpBuyer,
    itemName: source.itemName, qty: 10, date: '01/12/2026' };
  const rule = { companyKey: 'company', partyName: buyer };
  const id = postingRuleId(rule);
  assert.equal(postingPartyMatches(buyer, erpBuyer), false);
  await withClientAliases(buyer, aliases, async () => {
    assert.equal(postingPartyMatches(buyer, erpBuyer), true);
    assert.equal(postingPartyMatches(buyer, `${erpBuyer} MUMBAI`), false);
    assert.equal(postingRuleId(rule), id);
    assert.equal(postingCapacity(source, order, 10, []).projectedQty, 10);
    assert.throws(() => postingCapacity(source, order, 11, []), /allowed/);
    const evaluation = evaluateDispatchRules({ source, orders: [order], jobEntries: [fms] });
    assert.equal(evaluation.outcome, 'READY_TO_POST');
    assert.equal(evaluation.payloads[0].partyName, erpBuyer);
    assert.equal(source.partyName, buyer);
    assert.equal(clientAliasEvidence().status, 'verified');
  });
  assert.equal(postingPartyMatches(buyer, erpBuyer), false);
});

test('parallel requests cannot inherit another client alias group', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = withClientAliases(buyer, aliases, async () => {
    await gate;
    assert.equal(postingPartyMatches(buyer, erpBuyer), true);
    assert.equal(postingPartyMatches('Other Buyer', 'Other Alias'), false);
  });
  await withClientAliases('Other Buyer', async () => ['Other Alias'], async () => {
    assert.equal(postingPartyMatches('Other Buyer', 'Other Alias'), true);
    assert.equal(postingPartyMatches(buyer, erpBuyer), false);
    release();
  });
  await first;
});

test('write-time refresh rejects an alias removed after evaluation', async () => {
  await withClientAliases(buyer, aliases, async () => {
    assert.equal(postingPartyMatches(buyer, erpBuyer), true);
    await withClientAliases(buyer, async () => ({ aliases: [] }), () => {
      assert.equal(postingPartyMatches(buyer, erpBuyer), false);
    }, { fresh: true });
  });
});

test('unavailable or malformed alias data retains exact buyer guards', async () => {
  for (const load of [async () => { throw Error('Unauthorized'); }, async () => ({ aliases: [{ name: erpBuyer }] })]) {
    await withClientAliases(buyer, load, () => {
      assert.equal(postingPartyMatches(buyer, erpBuyer), false);
      assert.equal(postingPartyMatches(buyer, buyer), true);
      assert.equal(clientAliasEvidence().status, 'unavailable');
    });
  }
  assert.deepEqual(parseClientAliases({ aliases: [buyer, ` ${buyer} `] }), [buyer]);
  assert.throws(() => parseClientAliases({ data: [] }), /invalid/);
  assert.throws(() => parseClientAliases({ aliases: [''] }), /invalid/);
});

test('alias endpoint URL encodes the full buyer and uses dispatch bearer authentication', async t => {
  const before = process.env.ERP_DISPATCH_API_KEY;
  process.env.ERP_DISPATCH_API_KEY = 'test-alias-key';
  t.after(() => { if (before === undefined) delete process.env.ERP_DISPATCH_API_KEY; else process.env.ERP_DISPATCH_API_KEY = before; });
  const { getClientAliases } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/api/client-service/clients/aliases');
    assert.equal(parsed.searchParams.get('name'), buyer);
    assert.equal(options.headers.Authorization, 'Bearer test-alias-key');
    assert.equal(options.headers['x-service-key'], undefined);
    return Response.json({ aliases: [erpBuyer] });
  });
  assert.deepEqual(await getClientAliases(buyer), { aliases: [erpBuyer] });
});

test('a rejected bearer credential never returns alias grants', async t => {
  const before = process.env.ERP_DISPATCH_API_KEY;
  process.env.ERP_DISPATCH_API_KEY = 'rejected-test-key';
  t.after(() => { if (before === undefined) delete process.env.ERP_DISPATCH_API_KEY; else process.env.ERP_DISPATCH_API_KEY = before; });
  const { getClientAliases } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Unauthorized' }, { status: 401 }));
  await assert.rejects(getClientAliases(buyer), error => error.status === 401 && error.code === 'DISPATCH_HTTP_401');
});

test('an approved Tally label retries its exact canonical ERP name only after client-not-found', async t => {
  const before = process.env.ERP_DISPATCH_API_KEY;
  process.env.ERP_DISPATCH_API_KEY = 'test-alias-key';
  t.after(() => { if (before === undefined) delete process.env.ERP_DISPATCH_API_KEY; else process.env.ERP_DISPATCH_API_KEY = before; });
  const { getClientAliases } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'GET');
    const name = new URL(url).searchParams.get('name'); calls.push(name);
    return name === 'OM BOOKS INTERNATIONAL'
      ? Response.json({ canonicalClientName: name, aliasNames: [] })
      : Response.json({ message: 'Client not found.' }, { status: 404 });
  });
  assert.equal((await getClientAliases('Om Book International')).canonicalClientName, 'OM BOOKS INTERNATIONAL');
  assert.deepEqual(calls, ['Om Book International', 'OM BOOKS INTERNATIONAL']);
  calls.length = 0;
  await assert.rejects(getClientAliases('Other Buyer'), error => error.status === 404);
  assert.deepEqual(calls, ['Other Buyer']);
});

test('canonical alias fallback rejects auth failures and an unrelated client response', async t => {
  const before = process.env.ERP_DISPATCH_API_KEY;
  process.env.ERP_DISPATCH_API_KEY = 'test-alias-key';
  t.after(() => { if (before === undefined) delete process.env.ERP_DISPATCH_API_KEY; else process.env.ERP_DISPATCH_API_KEY = before; });
  const { getClientAliases } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    return new URL(url).searchParams.get('name') === 'OM BOOKS INTERNATIONAL'
      ? Response.json({ canonicalClientName: 'OTHER BUYER', aliasNames: [] })
      : Response.json({ message: 'Client not found.' }, { status: 404 });
  });
  await assert.rejects(getClientAliases('Om Book International'), error => error.code === 'ERP_CLIENT_ALIASES_INVALID');
  assert.equal(calls, 2);
  calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ message: 'Forbidden' }, { status: 403 }); });
  await assert.rejects(getClientAliases('Om Book International'), error => error.status === 403);
  assert.equal(calls, 1);
});

test('current ERP alias response includes the canonical name and only the declared alias names', async () => {
  const response = { id: 59, canonicalClientId: 59, canonicalClientName: erpBuyer,
    aliasNames: [buyer], aliases: [{ id: 60, name: buyer }], contactPerson: 'Unrelated Person' };
  assert.deepEqual(parseClientAliases(response), [erpBuyer, buyer]);
  await withClientAliases(buyer, async () => response, () => {
    assert.equal(postingPartyMatches(buyer, erpBuyer), true);
    assert.equal(postingPartyMatches(buyer, 'Unrelated Person'), false);
  });
  assert.throws(() => parseClientAliases({ ...response, aliasNames: [{ name: buyer }] }), /invalid/);
  assert.throws(() => parseClientAliases({ ...response, canonicalClientName: {} }), /invalid/);
});

test('manual JC/S.No lookup applies the same verified aliases and returns evidence to the ERP preview', async () => {
  const entry = { id: 11, jobNo: 900, jobCardId: 100, serialNumber: 2850, date: '28/10/2026',
    partyName: erpBuyer, itemName: 'Specific Printed Book', qty: 100 };
  const order = { id: 99, jobCardNo: 900, jobCardId: 100, partyName: erpBuyer,
    itemName: entry.itemName, orderQty: 100, pendingQty: 100 };
  const { GET } = await applicationModule('src/app/api/dispatch/job-lookup/route.js', {
    canAccessDispatch: async () => true, getClientAliases: aliases,
    findFmsEntries: async () => [entry], listDispatchOrders: async () => [order, { ...order, id: 100, partyName: 'Unrelated buyer' }],
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js']));
  const url = new URL('http://localhost/api/dispatch/job-lookup');
  for (const [key, value] of Object.entries({ jobNo: '900', serialNumber: '2850', date: '2026-11-24', partyName: buyer })) url.searchParams.set(key, value);
  const response = await GET(new Request(url));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'matched');
  assert.equal(body.matchedOrderId, 99);
  assert.equal(body.orders.length, 1);
  assert.equal(body.clientAliasEvidence.status, 'verified');
  assert.equal(body.clientAliasEvidence.query, buyer);
});
