// Check a synthetic account.add event through the shared webhook without
// pairing an Instagram account, opening a session, or messaging a chat.
import { createHmac, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { moved, checkCloud } from './hugo-cloud.mjs';
if (moved) {
  await checkCloud();
  process.exit(0);
}
const { DATABASE_URL, UNIPILE_WEBHOOK_SECRET: secret, APP_ORIGIN, UNIPILE_API_KEY } = process.env;
const stage = process.argv.includes('--stage');
const publicCheck = process.argv.includes('--tunnel');
const web = 'http://127.0.0.1:' + (stage ? 3376 : 3374);
const database = new URL(DATABASE_URL);
if (database.searchParams.get('host') !== resolve('.local') || database.pathname === '/igbot_groups')
  throw Error('Expected a separate local organizer.');
database.pathname = '/igbot_groups';
const groups = new Pool({ connectionString: database.href });
const state = 'test-' + randomUUID();
const id = 'synthetic-' + randomUUID();
const url = '/api/webhook';
async function check() {
  const settings = await (await fetch(web + '/api/status')).json();
  if (!settings.ready || settings.botHandle) throw Error('Organizer web server not ready');
  const bot = await (await fetch('http://127.0.0.1:3375/api/status')).json();
  if (!bot.ready || !bot.botHandle || !bot.ai) throw Error('Bot dashboard not ready');
  const connection = (
    await groups.query(`SELECT active,worker_at>now()-interval '60 seconds' AS recent,
        (SELECT count(*) FROM threads WHERE is_group AND bot_approved AND selected AND NOT muted AND NOT stopped) AS approvals FROM organizer`)
  ).rows[0];
  if (!connection?.recent) throw Error('Bot worker offline');
  console.log(
    'Organizer and private bot web servers ready. Group worker online. Instagram bot ' +
      (connection.active
        ? 'linked. Approved groups: ' + connection.approvals + '. Private replies ' + (bot.directMessages ? 'enabled.' : 'off.')
        : 'awaiting sign-in.'),
  );
  const response = await fetch('https://api.unipile.com/v2/webhooks/endpoints/', {
    redirect: 'error',
    headers: { 'X-API-KEY': UNIPILE_API_KEY },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error('Webhook settings unreachable');
  const endpoint = (await response.json()).data.find((h) => h.url === APP_ORIGIN + url);
  if (
    !endpoint?.enabled ||
    endpoint.secret !== secret ||
    !['account.add', 'account.reconnect', 'message.new', 'message.reaction.new'].every((e) =>
      endpoint.trigger_events.includes(e),
    )
  )
    throw Error('Verify the shared webhook URL, events and signing secret');
  if (endpoint.account_ids?.length)
    throw Error('Webhook is limited to specific accounts. It must cover the new bot.');
  console.log('Unipile endpoint verified for new accounts and reactions.');
  if (publicCheck) {
    const { tunnels } = await (await fetch('http://127.0.0.1:4040/api/tunnels')).json();
    if (
      stage ||
      !/^https:\/\/[a-z0-9-]+\.ngrok-free\.dev$/.test(APP_ORIGIN) ||
      !tunnels.some((t) => t.public_url === APP_ORIGIN && t.config.addr === web && !t.config.inspect)
    )
      throw Error('The registered HTTPS tunnel is not pointing at the organizer.');
    console.log('Checking delivery through the registered HTTPS tunnel.');
  }
  await groups.query(
    "INSERT INTO auth_attempt(state,session_id,expires_at,handoff) VALUES($1,$2,now()+interval '60 seconds',false)",
    [state, randomUUID()],
  );
  const body = JSON.stringify({
    id: randomUUID(),
    account_id: id,
    account_provider: 'instagram',
    type: 'account.add',
    created_at: new Date().toISOString(),
    payload: { state, account: { id, user_id: id, status: 'running', provider: 'instagram' } },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac('sha256', secret)
    .update(timestamp + '.' + body)
    .digest('hex');
  const send = (signature) =>
    fetch((publicCheck ? APP_ORIGIN : web) + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'unipile-signature': signature },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
  if ((await send('invalid')).status !== 401) throw Error('Unsigned event was not rejected');
  if (!(await send('t=' + timestamp + ',v0=' + digest)).ok) throw Error('Signed event rejected');
  const verified = await groups.query('SELECT 1 FROM auth_attempt WHERE state=$1 AND signed_id=$2', [
    state,
    id,
  ]);
  if (!verified.rowCount) throw Error('Signed test event did not reach the private bot');
  console.log('Unsigned event rejected. Signed test event reached the bot. No Instagram messages sent.');
}
try {
  await check();
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
} finally {
  await groups.query('DELETE FROM auth_attempt WHERE state=$1', [state]);
  await groups.end();
}
