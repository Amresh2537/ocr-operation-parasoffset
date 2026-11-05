import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('standalone diagnostic compares real request filters without uploads or config changes', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tally-diagnostic-test-'));
  const calls = [];
  const voucher = id => `<VOUCHER><GUID>v-${id}</GUID><MASTERID>${id}</MASTERID><ALTERID>100</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>GST SALE</VOUCHERTYPENAME><VOUCHERNUMBER>${id}</VOUCHERNUMBER></VOUCHER>`;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    calls.push(body);
    if (body.includes('<ID>BridgeCompanies</ID>')) return response.end('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>');
    const unexpected = body.includes('<ID>BridgeVouchers</ID>') && body.includes('$MasterID') ? voucher(99) : '';
    response.end(`<ENVELOPE>${voucher(1)}${voucher(2)}${unexpected}</ENVELOPE>`);
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const config = JSON.stringify({ companyName: 'PARAS', tallyUrl: `http://127.0.0.1:${server.address().port}`, appUrl: 'http://must-not-contact.invalid', token: 'SECRET_NOT_FOR_OUTPUT', voucherTypes: ['GST SALE'], watermark: 50 });
    const configPath = path.join(directory, 'config.json');
    await writeFile(configPath, config);
    const child = spawn(process.execPath, ['bridge/diagnose-tally.mjs'], { env: { ...process.env, TALLY_BRIDGE_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
    assert.equal(code, 0, errors);
    assert.equal(calls.length, 4);
    assert.match(output, /"GST SALE":2/);
    assert.match(output, /"count":3,"unexpected":1/);
    assert.match(output, /"count":2,"unexpected":0,"duplicate":0,"changed":0,"missingGuids":\[\]/);
    assert.ok(!output.includes('SECRET_NOT_FOR_OUTPUT'));
    assert.equal(await readFile(configPath, 'utf8'), config);
    assert.ok(calls.some(body => body.includes('$GUID = &quot;v-1&quot;')));
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
