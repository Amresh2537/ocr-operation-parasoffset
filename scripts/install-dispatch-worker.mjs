import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw Error('This installer is for the current macOS workstation.');
const root = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const label = 'com.parasoffset.dispatch-auto';
const directory = `${root}/output/dispatch-automatic`;
const target = `${homedir()}/Library/LaunchAgents/${label}.plist`;
const node = existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(node)}</string><string>${escape(root)}/scripts/dispatch-auto-worker.mjs</string></array>
<key>WorkingDirectory</key><string>${escape(root)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>ExitTimeOut</key><integer>300</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>${escape(directory)}/worker.stdout.log</string>
<key>StandardErrorPath</key><string>${escape(directory)}/worker.stderr.log</string>
</dict></plist>
`;
await mkdir(directory, { recursive: true });
const prepared = `${directory}/${label}.plist`;
await writeFile(prepared, plist, { mode: 0o600 });
execFileSync('/usr/bin/plutil', ['-lint', prepared], { stdio: 'inherit' });
if (process.argv.includes('--install')) {
  if (existsSync(target) && !(await readFile(target, 'utf8')).includes(escape(root))) throw Error('An existing worker belongs to another project.');
  await mkdir(`${homedir()}/Library/LaunchAgents`, { recursive: true });
  if (existsSync(target)) {
    // Only this project's previously installed service can be restarted.
    try { execFileSync('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'pipe' }); } catch { /* Not loaded yet. */ }
  }
  await writeFile(target, plist, { mode: 0o600 });
  // launchd may acknowledge bootout just before the old job is fully removed.
  for (let attempt = 0; ; attempt++) {
    try { execFileSync('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, target], { stdio: 'pipe' }); break; }
    catch (error) {
      if (error.status !== 5 || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  execFileSync('/bin/launchctl', ['enable', `gui/${process.getuid()}/${label}`], { stdio: 'inherit' });
  console.log(JSON.stringify({ installed: true, label, path: target, logs: directory }));
} else console.log(JSON.stringify({ prepared, install: 'node scripts/install-dispatch-worker.mjs --install' }));
