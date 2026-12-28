// Open the pilot in the local browser without printing a reusable invite in a terminal or chat.
import { spawnSync } from 'node:child_process';
const origin = process.env.APP_ORIGIN,
  invite = process.env.PILOT_INVITE;
if (
  process.platform !== 'darwin' ||
  !/^https:\/\/[a-z0-9-]+\.ngrok-free\.dev$/.test(origin || '') ||
  !/^[\da-f]{64}$/i.test(invite || '')
)
  throw Error('This helper is for the private Mac pilot only.');
const { tunnels } = await (await fetch('http://127.0.0.1:4040/api/tunnels')).json();
if (
  !tunnels.some(
    (t) => t.public_url === origin && t.config.addr === 'http://127.0.0.1:3374' && !t.config.inspect,
  )
)
  throw Error('Check that the private pilot tunnel is running.');
const res = await fetch('http://127.0.0.1:3374/api/status');
if (!res.ok || !(await res.json()).ready) throw Error('Run npm run check:pilot first.');
const launched = spawnSync('osascript', ['-'], {
  input: 'tell application "Google Chrome" to open location "' + origin + '/#invite=' + invite + '"',
  stdio: ['pipe', 'ignore', 'ignore'],
  env: { HOME: process.env.HOME, PATH: process.env.PATH },
});
if (launched.status !== 0) throw Error('Open the private setup link in your browser instead.');
