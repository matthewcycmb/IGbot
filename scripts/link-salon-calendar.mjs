// Supervised setup for a verified requester present at this Mac. Never send the link to a DM.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { salonCalendarOwner } from '../src/server/salon-calendar.ts';
import { linkTools } from './link-tools.mjs';

export async function linkSalonCalendar(actorKey, options = {}) {
  const user = salonCalendarOwner(actorKey);
  const key = process.env.HUGO_SALON_COMPOSIO_SETUP_KEY;
  const auth = process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID;
  if (!key || !/^[!-~]{1,512}$/.test(key) || !auth || !/^ac_[\w-]{1,128}$/.test(auth)) throw Error();

  const query = new URLSearchParams({
    user_ids: user,
    toolkit_slugs: 'googlecalendar',
    account_type: 'PRIVATE',
    statuses: 'ACTIVE',
    limit: '1',
  });
  const result = await fetch('https://backend.composio.dev/api/v3/connected_accounts?' + query, {
    headers: { 'x-api-key': key },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!result.ok) throw Error();
  const data = await result.json();
  if (!Array.isArray(data.items) || data.items.length || data.next_cursor || data.total_items) throw Error();

  // Reuse the validated Chrome OAuth flow with an isolated profile and no operator fallbacks.
  // The runtime looks up this user's account in Composio and never needs a local mapping.
  const dir = mkdtempSync(join(tmpdir(), 'hugo-salon-'));
  try {
    const file = join(dir, 'connection');
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    const [result] = await linkTools(['googlecalendar'], {
      file,
      env: {
        COMPOSIO_API_KEY: key,
        IGBOT_COMPOSIO_USER_ID: user,
        IGBOT_GOOGLECALENDAR_AUTH_CONFIG_ID: auth,
      },
      open: options.open,
      sleep: options.sleep,
    });
    if (!result.ok) throw Error();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.stdin.isTTY) throw Error();
    await linkSalonCalendar(readFileSync(0, 'utf8').trim());
    console.log('Private calendar connection verified.');
  } catch {
    console.error(
      'Check the private actor key, existing connections, OAuth configuration and Google approval.',
    );
    process.exitCode = 1;
  }
}
