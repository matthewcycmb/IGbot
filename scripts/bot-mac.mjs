// Companion to pilot-mac.mjs. The bot has its own private browser session,
// database, loopback dashboard and worker. Share only the provider and AI keys.
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Pool } from 'pg';
import { superviseBot } from './bot-supervisor.mjs';
import { moved, openCloud } from './hugo-cloud.mjs';

const action = process.argv[2];
if (moved) {
  if (action !== 'open') {
    console.error(
      'Hugo is running in the cloud. The Mac database is a retired snapshot. Use npm run bot:open.',
    );
    process.exit(1);
  }
  await openCloud();
  process.exit(0);
}
const root = resolve('.local');
const profile = resolve(root, 'bot.env');
const build = resolve(root, 'group-pilot');
const origin = 'http://127.0.0.1:3375';
const personal = new URL(process.env.DATABASE_URL);
const groups = new URL(personal);
groups.pathname = '/igbot_groups';
if (
  personal.hostname !== 'localhost' ||
  personal.searchParams.get('host') !== root ||
  personal.pathname === groups.pathname ||
  personal.searchParams.has('dbname')
)
  throw Error('Requires the existing local Mac pilot on its private PostgreSQL socket.');

async function setup() {
  const pool = new Pool({ connectionString: personal.href });
  try {
    const existing = await pool.query("SELECT 1 FROM pg_database WHERE datname='igbot_groups'");
    if (existing.rowCount && !existsSync(profile))
      throw Error('Unrecognized group database. Check the existing installation.');
    if (!existing.rowCount) await pool.query('CREATE DATABASE igbot_groups');
  } finally {
    await pool.end();
  }
  if (!existsSync(profile)) {
    const secret = () => randomBytes(32).toString('hex');
    writeFileSync(profile, 'APP_SECRET=' + secret() + '\nPILOT_INVITE=' + secret() + '\nBOT_HANDLE=igbot\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  const group = new Pool({ connectionString: groups.href });
  try {
    if ((await group.query('SELECT current_database() AS name')).rows[0].name !== 'igbot_groups')
      throw Error('Unexpected database.');
    for (const schema of ['scripts/schema.sql', 'scripts/google.sql'])
      await group.query(readFileSync(schema, 'utf8'));
    console.log('Separate group database and private setup link ready.');
  } finally {
    await group.end();
  }
}

async function run() {
  if (action === 'setup') return setup();
  const settings = parseEnv(readFileSync(profile, 'utf8'));
  const { APP_SECRET, PILOT_INVITE, BOT_HANDLE } = settings;
  if (
    !/^[0-9a-f]{64}$/.test(PILOT_INVITE) ||
    !/^[0-9a-f]{64}$/.test(APP_SECRET) ||
    PILOT_INVITE === process.env.PILOT_INVITE ||
    APP_SECRET === process.env.APP_SECRET
  )
    throw Error('Invalid bot configuration.');
  if (action === 'open') {
    const response = await fetch(origin + '/api/status');
    const status = await response.json();
    if (!response.ok || !status.ready || status.botHandle !== BOT_HANDLE)
      throw Error('Start the dedicated bot dashboard first.');
    const opened = spawnSync('osascript', ['-'], {
      input:
        'tell application "Google Chrome" to open location "' + origin + '/#invite=' + PILOT_INVITE + '"',
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { HOME: process.env.HOME, PATH: process.env.PATH },
    });
    if (opened.status !== 0) throw Error('Could not open the private bot dashboard.');
    return;
  }
  if (action !== 'start' || !existsSync(resolve(build, '.next/BUILD_ID')))
    throw Error('Build the group pilot first.');
  const pool = new Pool({ connectionString: personal.href });
  const identity = await pool.query('SELECT self_id FROM organizer');
  await pool.end();
  if (!identity.rows[0]?.self_id) throw Error('Start the organizer pilot first.');
  const keys = [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'UNIPILE_API_KEY',
    'UNIPILE_WEBHOOK_SECRET',
  ];
  const env = {
    ...Object.fromEntries(keys.map((key) => [key, process.env[key]])),
    ...Object.fromEntries(
      [
        'COMPOSIO_API_KEY',
        'IGBOT_COMPOSIO_USER_ID',
        'IGBOT_COMPOSIO_ACTIONS',
        'IGBOT_GMAIL_ACCOUNT_ID',
        'IGBOT_GOOGLECALENDAR_ACCOUNT_ID',
        'IGBOT_GOOGLETASKS_ACCOUNT_ID',
        'IGBOT_ACTION_URL',
        'IGBOT_DIRECT_MESSAGES',
        'IGBOT_NAME',
        'IGBOT_MODEL',
        'HUGO_KIMI_ENABLED',
        'OPENROUTER_API_KEY',
        'IGBOT_ACTION_SECRET',
        'OPENTABLE_CLIENT_ID',
        'OPENTABLE_CLIENT_SECRET',
        'IGBOT_OPENTABLE_DINER',
        'IGBOT_OPENTABLE_RESTAURANTS',
        'IGBOT_OPENTABLE_LIVE',
        'IGBOT_BROWSER_TABLES',
        'IGBOT_TABLE_BROWSER',
        'HUGO_REQUEST_FORMS',
        'HUGO_BIG_WAY_STORES',
        'IGBOT_TABLE_EMAIL',
        'IGBOT_PHONE_LIVE',
        'CALLFORME_KEY',
        'IGBOT_PHONE_DINER',
        'BROWSERBASE_API_KEY',
        'BROWSERBASE_PROJECT_ID',
        'DUFFEL_ACCESS_TOKEN',
        'IGBOT_DUFFEL_TRAVELLER',
        'IGBOT_DUFFEL_LIVE',
        'IGBOT_SHOP_DOMAIN',
      ].map((key) => [key, settings[key] ?? process.env[key]]),
    ),
    HUGO_WEB_ENABLED: settings.HUGO_WEB_ENABLED ?? process.env.HUGO_WEB_ENABLED ?? '1',
    HUGO_PUBLIC_SITES: settings.HUGO_PUBLIC_SITES ?? process.env.HUGO_PUBLIC_SITES,
    HUGO_ISOLATED_DESKTOP: settings.HUGO_ISOLATED_DESKTOP ?? '0',
    APP_ORIGIN: origin,
    APPROVED_SCOPE: 'bot',
    BOT_LOCAL_RELAY: '1',
    IGBOT_RECORD_USAGE: '1',
    IGBOT_CONNECTOR_FILE: profile,
    BOT_HANDLE,
    APP_SECRET,
    PILOT_INVITE,
    DATABASE_URL: groups.href,
    BOT_EXCLUDED_USER: identity.rows[0].self_id,
  };
  if (!env.UNIPILE_API_KEY || !env.UNIPILE_WEBHOOK_SECRET || !env.OPENAI_API_KEY)
    throw Error('Missing service key.');
  const web = [
    resolve('node_modules/next/dist/bin/next'),
    'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    '3375',
  ];
  const worker = ['--import', 'tsx', 'scripts/worker.ts'];
  const start = (name) =>
    spawn(process.execPath, name === 'web' ? web : worker, { cwd: build, env, stdio: 'inherit' });
  const listener = () => {
    const result = spawnSync('/usr/sbin/lsof', ['-nP', '-t', '-iTCP@127.0.0.1:3375', '-sTCP:LISTEN'], {
      env: {},
      encoding: 'utf8',
      timeout: 2000,
    });
    if (result.status === 1 && !result.stdout && !result.stderr) return;
    if (result.status !== 0 || !/^[1-9]\d*$/.test(result.stdout.trim()))
      throw Error('Cannot verify the Hugo dashboard listener.');
    return Number(result.stdout);
  };
  const shutdown = new AbortController();
  process.once('SIGTERM', () => shutdown.abort());
  process.once('SIGINT', () => shutdown.abort());
  process.exitCode = await superviseBot({ start, listener, signal: shutdown.signal });
}
run().catch((err) => {
  console.error('Group pilot unavailable.', err.code ?? err.message);
  process.exitCode = 1;
});
