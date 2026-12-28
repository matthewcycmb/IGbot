// A per-user launch agent survives logout and catches edits made while asleep.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin')
  throw Error('Automatic local watching requires macOS. Run npm run qa for one pass.');
const root = fileURLToPath(new URL('..', import.meta.url));
const label = 'local.igbot.qa';
const domain = 'gui/' + process.getuid();
const plist = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
const script = join(root, 'scripts', 'qa.mjs');
const log = join(root, '.local', 'qa', 'watch.log');
const command = process.argv[2];
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const run = (...args) => execFileSync('/bin/launchctl', args, { stdio: 'pipe' });
const loaded = () =>
  spawnSync('/bin/launchctl', ['print', domain + '/' + label], { stdio: 'ignore' }).status === 0;
if (!['install', 'remove'].includes(command)) throw Error('Use install or remove.');
if (existsSync(plist) && !readFileSync(plist, 'utf8').includes('<string>' + escape(script) + '</string>'))
  throw Error('Another checkout already owns this LaunchAgent.');
if (loaded()) {
  if (!existsSync(plist)) throw Error('Cannot identify the existing launch agent.');
  run('bootout', domain + '/' + label);
}
if (command === 'remove') {
  if (existsSync(plist)) unlinkSync(plist);
  console.log('IGbot automatic testing stopped. Reports are preserved.');
} else {
  mkdirSync(dirname(plist), { recursive: true });
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  const bin = dirname(process.execPath);
  const args = [process.execPath, script, '--if-changed', '--watch']
    .map((v) => '<string>' + escape(v) + '</string>')
    .join('');
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${args}</array>
  <key>WorkingDirectory</key><string>${escape(root)}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${escape(bin)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>${escape(homedir())}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${escape(log)}</string>
  <key>StandardErrorPath</key><string>${escape(log)}</string>
</dict></plist>\n`,
    { mode: 0o600 },
  );
  execFileSync('/usr/bin/plutil', ['-lint', plist]);
  run('bootstrap', domain, plist);
  if (!loaded()) throw Error('The QA agent did not load.');
  console.log('IGbot QA checks for changes every minute while logged in. Run npm run qa:unwatch to stop.');
}
