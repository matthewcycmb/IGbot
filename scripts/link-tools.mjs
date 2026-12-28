// Mac operator setup only. Never return OAuth URLs or credentials to Instagram.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const supported = ['gmail', 'googlecalendar', 'googletasks'];
const base = 'https://backend.composio.dev/api/v3.1';
const authId = /^ac_[\w-]{1,128}$/;
const accountId = /^ca_[\w-]{1,128}$/;
const ownerKey = 'IGBOT_COMPOSIO_USER_ID';

function openLink(url) {
  // The one-time link goes to Chrome via stdin, never argv or a subprocess environment.
  const result = spawnSync('/usr/bin/osascript', ['-'], {
    input: 'tell application "Google Chrome" to open location ' + JSON.stringify(url),
    env: { HOME: process.env.HOME },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  if (result.status !== 0) throw Error();
}

async function authConfig(api, slug, explicit) {
  const eligible = (cfg) =>
    authId.test(cfg.id) &&
    cfg.toolkit?.slug === slug &&
    cfg.status === 'ENABLED' &&
    cfg.auth_scheme === 'OAUTH2';
  if (explicit) {
    if (!authId.test(explicit)) throw Error();
    const cfg = await api('/auth_configs/' + explicit);
    if (cfg.id !== explicit || !eligible(cfg)) throw Error();
    return explicit;
  }
  const results = await api('/auth_configs?toolkit_slug=' + slug + '&is_composio_managed=true&limit=200');
  const options = results.items.filter((cfg) => eligible(cfg) && cfg.is_composio_managed === true);
  if (options.length > 1 || results.next_cursor) throw Error();
  if (options.length === 1) return options[0].id;
  const created = await api('/auth_configs', { toolkit: { slug } });
  const cfg = created.auth_config;
  if (
    created.toolkit?.slug !== slug ||
    !cfg?.is_composio_managed ||
    cfg.auth_scheme !== 'OAUTH2' ||
    !authId.test(cfg.id)
  )
    throw Error();
  return cfg.id;
}

async function connect(api, slug, owner, configuredId, existing, open, sleep) {
  let id = existing;
  let auth = configuredId;
  let deadline = Date.now() + 600000;
  if (!existing) {
    auth = await authConfig(api, slug, configuredId);
    const link = await api('/connected_accounts/link', { auth_config_id: auth, user_id: owner });
    id = link.connected_account_id;
    deadline = Math.min(deadline, Date.parse(link.expires_at));
    if (
      !accountId.test(id) ||
      !(deadline > Date.now()) ||
      !/^https:\/\/connect\.composio\.dev\/link\/[\w-]+$/.test(link.redirect_url) ||
      (link.experimental?.account_type && link.experimental.account_type !== 'PRIVATE')
    )
      throw Error();
    await open(link.redirect_url);
  }
  if (!accountId.test(id)) throw Error();
  for (let n = 0; n < 200 && Date.now() < deadline; n++) {
    const live = await api('/connected_accounts/' + id);
    if (
      live.id !== id ||
      live.user_id !== owner ||
      live.toolkit?.slug !== slug ||
      live.is_disabled !== false ||
      live.auth_config?.is_disabled ||
      !authId.test(live.auth_config?.id) ||
      (auth && live.auth_config.id !== auth) ||
      (live.experimental?.account_type && live.experimental.account_type !== 'PRIVATE')
    )
      throw Error();
    if (live.status === 'ACTIVE') return id;
    if (existing || !['INITIALIZING', 'INITIATED', 'PENDING'].includes(live.status)) throw Error();
    await sleep(3000);
  }
  throw Error();
}

function save(file, previous, values) {
  // Preserve unrelated settings verbatim. A concurrent edit must not be lost.
  let next = previous;
  for (const [key, value] of Object.entries(values)) {
    const entry = new RegExp('^(?:export[ \\t]+)?' + key + '[ \\t]*=.*$', 'gm');
    next = entry.test(next)
      ? next.replace(entry, key + '=' + value)
      : next.trimEnd() + '\n' + key + '=' + value + '\n';
  }
  if (next === previous) return next;
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
  try {
    if (readFileSync(file, 'utf8') !== previous) throw Error();
    renameSync(temp, file);
  } catch {
    unlinkSync(temp);
    throw Error();
  }
  return next;
}

export async function linkTools(names, options = {}) {
  const namesToLink = names.length ? [...new Set(names)] : supported;
  if (!namesToLink.every((slug) => supported.includes(slug)))
    throw Error('Choose gmail, googlecalendar or googletasks.');
  const file = options.file ?? resolve('.local/bot.env');
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0)
    throw Error('Expected a private desktop bot settings file.');
  let previous = readFileSync(file, 'utf8');
  const settings = parseEnv(previous);
  const env = options.env ?? process.env;
  // Setup can use a more narrowly scoped temporary setup key than the worker.
  const key = env.COMPOSIO_API_KEY || settings.COMPOSIO_API_KEY;
  if (!key || !/^[!-~]{1,512}$/.test(key))
    throw Error('Set COMPOSIO_API_KEY in the private bot settings or environment.');
  const owner = settings[ownerKey] || env[ownerKey] || 'igbot-' + randomUUID();
  if (!/^[\w.:@-]{1,128}$/.test(owner)) throw Error('Invalid owner key.');
  async function api(path, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  const results = [];
  for (const slug of namesToLink) {
    const prefix = 'IGBOT_' + slug.toUpperCase();
    const authKey = prefix + '_AUTH_CONFIG_ID',
      idKey = prefix + '_ACCOUNT_ID';
    try {
      const id = await connect(
        api,
        slug,
        owner,
        settings[authKey] || env[authKey],
        settings[idKey] || env[idKey],
        options.open ?? openLink,
        options.sleep ?? wait,
      );
      previous = save(file, previous, { [ownerKey]: owner, [idKey]: id });
      results.push({ slug, ok: true });
    } catch {
      results.push({ slug, ok: false });
    }
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log('Approve each requested Google connection in Chrome using your own account.');
    const results = await linkTools(process.argv.slice(2));
    for (const { slug, ok } of results) {
      console.log(slug, ok ? 'verified' : 'unavailable. Check the project, OAuth configuration and consent.');
      if (!ok) process.exitCode = 1;
    }
    if (results.some((r) => r.ok))
      console.log('Refresh the bot dashboard to see your connections.');
  } catch {
    console.error(
      'Setup unavailable. Check the private bot settings, toolkit names and Composio project key.',
    );
    process.exitCode = 1;
  }
}
