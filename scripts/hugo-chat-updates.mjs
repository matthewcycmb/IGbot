// Read-only unless explicitly enabled. The production key stays on the operator's machine.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const endpoint = 'https://api.unipile.com/v2/webhooks/endpoints/';
const target = 'https://hugo-instagram.vercel.app/api/webhook';
const signals = ['chat.update', 'message.receipt.read'];
const required = ['message.new', 'message.reaction.new', 'account.reconnect'];

function check(condition) {
  if (!condition) throw Error('Verification failed');
}

async function run() {
  const args = process.argv.slice(2);
  check(!args.length || (args.length === 1 && args[0] === '--enable'));
  const account = readFileSync('.local/cloud/cloud-active', 'utf8').trim();
  const key = parseEnv(readFileSync('.env.local', 'utf8')).UNIPILE_API_KEY?.trim();
  check(key && /^acc_[A-Za-z0-9_-]+$/.test(account));

  async function request(id = '', events) {
    const response = await fetch(endpoint + encodeURIComponent(id), {
      method: events ? 'PATCH' : 'GET',
      headers: { 'X-API-KEY': key, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
      // Omit account_ids entirely. An empty selection would enable every account.
      body: events && JSON.stringify({ trigger_events: events }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    check(response.ok);
    if (events) return response.body?.cancel();
    return response.json();
  }

  async function read() {
    const page = await request();
    const hooks = page.data;
    // The default page has 20 entries. Never update from a potentially partial view.
    check(
      Array.isArray(hooks) && hooks.length < 20 && !page.next_offset && !page.next_cursor && !page.has_more,
    );
    check(page.total_count == null || Number(page.total_count) === hooks.length);
    check(hooks.every((h) => typeof h.enabled === 'boolean'));
    const active = hooks.filter((h) => h.enabled);
    check(active.every((h) => Array.isArray(h.account_ids) && h.account_ids.length > 0));
    const matches = active.filter((h) => h.url === target || h.account_ids.includes(account));
    check(matches.length === 1);
    const [h] = matches;
    check(h.url === target && h.account_ids.length === 1 && h.account_ids[0] === account);
    check(/^we_[A-Za-z0-9_-]+$/.test(h.id) && hooks.filter((item) => item.id === h.id).length === 1);
    check(typeof h.secret === 'string' && h.secret.trim());
    const events = h.trigger_events;
    check(Array.isArray(events) && events.every((e) => typeof e === 'string' && e.trim()));
    check(new Set(events).size === events.length && required.every((e) => events.includes(e)));
    return h;
  }

  const before = await read();
  const missing = signals.filter((event) => !before.trigger_events.includes(event));
  if (missing.length) {
    if (!args.length) return console.log('Hugo is missing ' + missing.join(', '));
    const events = [...before.trigger_events, ...missing];
    await request(before.id, events);
    const after = await read();
    check(after.id === before.id && after.secret === before.secret);
    check(
      after.trigger_events.length === events.length && events.every((e) => after.trigger_events.includes(e)),
    );
  }
  console.log('Hugo chat updates and read hints are enabled and verified.');
}

run().catch(() => {
  console.error('Hugo chat updates could not be verified. Check the dedicated webhook.');
  process.exitCode = 1;
});
