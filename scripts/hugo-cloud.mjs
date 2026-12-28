import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// Pin the host. Neither a local environment override nor a redirect should
// ever receive the operator's private invite.
const origin = 'https://hugo-instagram.vercel.app';
const marker = '.local/cloud/cloud-active';
export const moved = existsSync(marker);
const request = (path, options) =>
  fetch(origin + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });

async function verifyHost() {
  const res = await request('/api/status');
  const state = await res.json();
  const expected = parseEnv(readFileSync('.local/bot.env', 'utf8'))
    .BOT_HANDLE?.trim()
    .replace(/^@/, '')
    .toLowerCase();
  if (!expected || state.botHandle !== expected)
    throw Error('Check BOT_HANDLE on the Mac and the deployed Hugo project');
  if (!res.ok || !state.ready || state.signedIn || state.profile) throw Error('Unexpected cloud dashboard');
  return state;
}

async function unipile(path) {
  const res = await fetch('https://api.unipile.com/v2/' + path, {
    redirect: 'error',
    headers: { 'X-API-KEY': process.env.UNIPILE_API_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error('Could not verify Hugo via Unipile (' + res.status + ')');
  return res.json();
}

// The account label can still show the username from the day it was linked.
// Check the profile by stable ID only during operator checks, never per message.
async function verifyProfile(id, handle) {
  const account = await unipile('accounts/' + encodeURIComponent(id));
  if (
    account.id !== id ||
    account.provider?.toLowerCase() !== 'instagram' ||
    account.status !== 'running' ||
    account.is_locked ||
    !account.user_id
  )
    throw Error('Check the linked Instagram account');
  const profile = await unipile(encodeURIComponent(id) + '/users/' + encodeURIComponent(account.user_id));
  if (profile.object !== 'UserProfile' || profile.provider !== 'instagram' || profile.id !== account.user_id)
    throw Error('Could not verify Instagram profile identity');
  if (profile.public_identifier?.toLowerCase() !== handle)
    throw Error(
      'Instagram username changed. Verify the profile and update Hugo’s BOT_HANDLE and saved username.',
    );
}

export async function openCloud() {
  await verifyHost();
  const invite = readFileSync('.local/cloud/invite', 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(invite)) throw Error('Missing private cloud invite');
  const result = spawnSync('osascript', ['-'], {
    input: 'tell application "Google Chrome" to open location "' + origin + '/#invite=' + invite + '"',
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  });
  if (result.status !== 0) throw Error('Could not open Hugo in Chrome');
}

export async function checkCloud() {
  const [state, live, ready, cron, unsigned, endpoints] = await Promise.all([
    verifyHost(),
    request('/api/health/live'),
    request('/api/health/ready'),
    request('/api/hugo-run'),
    request('/api/webhook', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }),
    unipile('webhooks/endpoints/'),
  ]);
  if (!state.ai || !state.directMessages || live.status !== 200)
    throw Error('Cloud worker, database or bot configuration unavailable');
  if (ready.status !== 200) {
    const dm = await request('/api/health/dm-ready');
    if (dm.status === 200)
      throw Error('Meta private DMs ready. Group delivery unavailable. Check Hugo’s Unipile connection.');
    throw Error('Check the worker, database and Instagram connections.');
  }
  if (cron.status !== 401 || unsigned.status !== 401) throw Error('Check cloud endpoint authentication');
  const id = readFileSync(marker, 'utf8').trim();
  const hooks = endpoints.data.filter(
    (h) => h.enabled && (!h.account_ids?.length || h.account_ids.includes(id)),
  );
  if (
    !id ||
    hooks.length !== 1 ||
    hooks[0].url !== origin + '/api/webhook' ||
    hooks[0].account_ids?.length !== 1 ||
    !hooks[0].secret ||
    !['message.new', 'message.reaction.new', 'account.reconnect'].every((e) =>
      hooks[0].trigger_events.includes(e),
    )
  )
    throw Error('Check the dedicated Unipile webhook and account scope');
  await verifyProfile(id, state.botHandle);
  console.log(
    'Hugo cloud is ready. Instagram @' +
      state.botHandle +
      ', database, heartbeat, webhook scope and endpoint authentication verified.',
  );
}
