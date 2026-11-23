// Install this project's existing read-only-Sheets/source-only importer as a
// macOS user service. Does not enable ERP posting or Dispatch automation.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const option = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const spreadsheetId = option('spreadsheet');
if (process.platform !== 'darwin' || !/^[\w-]{10,}$/.test(spreadsheetId || '')) throw Error('macOS and a valid Sheet ID are required');
const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const label = 'com.parasoffset.tally-sheet-sync';
const directory = `${root}/output/tally-sheet-sync-20261121`;
const target = `${homedir()}/Library/LaunchAgents/${label}.plist`;
const node = existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(node)}</string><string>${escape(root)}/scripts/sync-tally-sheet.mjs</string><string>--spreadsheet=${spreadsheetId}</string><string>--limit=100</string><string>--apply</string><string>--watch</string></array>
<key>WorkingDirectory</key><string>${escape(root)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>
<key>ExitTimeOut</key><integer>300</integer><key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>${escape(directory)}/worker.stdout.log</string>
<key>StandardErrorPath</key><string>${escape(directory)}/worker.stderr.log</string>
</dict></plist>`;
await mkdir(directory, { recursive: true });
const prepared = `${directory}/${label}.plist`;
await writeFile(prepared, plist, { mode: 0o600 });
execFileSync('/usr/bin/plutil', ['-lint', prepared], { stdio: 'inherit' });
if (process.argv.includes('--install')) {
  if (existsSync(target) && !(await readFile(target, 'utf8')).includes(escape(root))) throw Error('An existing service belongs to another project');
  const pid = Number(option('replace-pid') || 0);
  if (pid) {
    const command = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (!command.includes('scripts/sync-tally-sheet.mjs') || !command.includes(`--spreadsheet=${spreadsheetId}`)) throw Error('Replacement PID is not the expected Sheet sync');
    process.kill(pid, 'SIGTERM');
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      try { process.kill(pid, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    try { process.kill(pid, 0); throw Error('Old source transaction is still settling; service installation deferred'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  if (existsSync(target)) try { execFileSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'pipe' }); } catch { /* Not loaded. */ }
  await mkdir(`${homedir()}/Library/LaunchAgents`, { recursive: true });
  await writeFile(target, plist, { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try { execFileSync('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, target], { stdio: 'pipe' }); break; }
    catch (error) { if (error.status !== 5 || attempt >= 5) throw error; await new Promise(resolve => setTimeout(resolve, 500)); }
  }
  execFileSync('/bin/launchctl', ['enable', `gui/${process.getuid()}/${label}`], { stdio: 'pipe' });
  console.log(JSON.stringify({ installed: true, label, target, spreadsheetId, intervalMs: 120000 }));
} else console.log(JSON.stringify({ prepared, spreadsheetId, install: 'Run with --install to register the user service' }));
