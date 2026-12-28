// Bring this Mac's private pilot back after sleep or a restart.
// Refuse to publish any service other than this production build.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';

const root = resolve('.local');
const cluster = resolve(root, 'postgres');
const site = process.env.APP_ORIGIN;
const port = 3374;
if (
  process.platform !== 'darwin' ||
  !site ||
  !/^https:\/\/[a-z0-9-]+\.ngrok-free\.dev$/.test(site) ||
  !existsSync(resolve(cluster, 'PG_VERSION'))
) {
  throw new Error('Requires an existing local pilot cluster and your registered HTTPS tunnel in .env.local.');
}
const toolsEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  USER: process.env.USER,
  LANG: 'en_US.UTF-8',
};
function run(cmd, args, env = toolsEnv) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', env });
  if (result.status !== 0) throw Error('Check ' + cmd + ' before restarting.');
}
const children = [];
let stopped = false;
function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}
function start(cmd, args, env) {
  const child = spawn(cmd, args, { stdio: 'inherit', env });
  children.push(child);
  child.once('error', () => stop(1));
  child.once('exit', (code) => stop(code ?? 1));
}
async function waitFor(url, validate) {
  for (let n = 0; !stopped && n < 30; n++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok && validate(await res.json())) return;
    } catch {}
    await wait(500);
  }
  throw Error('Pilot service unavailable. Verify your local processes and the registered tunnel.');
}
async function launch() {
  if (!existsSync('.next/BUILD_ID')) throw Error('Run npm run build before starting.');
  const probe = createServer();
  probe.listen(port, '127.0.0.1');
  try {
    await once(probe, 'listening');
  } catch {
    throw Error('Port 3374 in use. Check the existing pilot first.');
  }
  probe.close();
  const status = spawnSync('pg_ctl', ['-D', cluster, 'status'], { env: toolsEnv, stdio: 'ignore' });
  if (status.status !== 0)
    run('pg_ctl', [
      '-D',
      cluster,
      '-l',
      resolve(root, 'pg.log'),
      '-o',
      `-k "${root}" -c listen_addresses='' -p 55437`,
      '-w',
      'start',
    ]);
  run('npm', ['run', 'db:setup'], process.env);
  run('npm', ['run', 'check:pilot'], process.env);
  process.on('SIGINT', () => stop());
  process.on('SIGTERM', () => stop());
  const webEnv = { ...process.env };
  if (existsSync(resolve(root, 'bot.env'))) {
    const groups = new URL(process.env.DATABASE_URL);
    groups.pathname = '/igbot_groups';
    webEnv.GROUP_DATABASE_URL = groups.href;
  }
  start(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    webEnv,
  );
  await waitFor('http://127.0.0.1:3374/api/status', (s) => s.ready);
  start('ngrok', ['http', 'http://127.0.0.1:3374', '--url=' + site, '--inspect=false'], toolsEnv);
  await waitFor('http://127.0.0.1:4040/api/tunnels', (s) =>
    s.tunnels.some(
      (t) => t.public_url === site && t.config.addr === 'http://127.0.0.1:3374' && !t.config.inspect,
    ),
  );
  start(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], process.env);
  console.log('Pilot running. Keep this Mac online. Press Ctrl+C to stop the worker, server and tunnel.');
}
try {
  await launch();
} catch (e) {
  console.error(e.message);
  stop(1);
}
