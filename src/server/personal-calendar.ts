import { z } from 'zod';
import { equal, origin, token } from './config';
import { salonCalendarOwner } from './salon-calendar';

const base = 'https://backend.composio.dev/api/v3/connected_accounts/';
const id = z.string().regex(/^ca_[\w-]{1,128}$/);
const experimental = z.object({ account_type: z.literal('PRIVATE').optional() }).optional();
const link = z.object({
  redirect_url: z.string().regex(/^https:\/\/connect\.composio\.dev\/link\/[\w-]+$/),
  connected_account_id: id,
  expires_at: z.iso.datetime({ offset: true }),
  experimental,
});
const account = z.object({
  id,
  user_id: z.string(),
  status: z.string(),
  is_disabled: z.boolean(),
  auth_config: z.object({ id: z.string(), auth_scheme: z.literal('OAUTH2'), is_disabled: z.boolean() }),
  toolkit: z.object({ slug: z.literal('googlecalendar') }),
  experimental,
});
type Connection = { ownerKey: string; id: string };
export type Attempt = Connection & { state: string; expires: number };
export function calendarAvailable() {
  return !!(
    process.env.HUGO_CALENDAR_LINK_KEY &&
    process.env.HUGO_SALON_COMPOSIO_API_KEY &&
    /^ac_[\w-]+$/.test(process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID ?? '')
  );
}
async function request(method: 'GET' | 'POST' | 'DELETE', path: string, body?: object) {
  const key = process.env.HUGO_CALENDAR_LINK_KEY;
  if (!key) throw Error('Linking unavailable');
  const r = await fetch(base + path, {
    method,
    headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (method !== 'POST' && r.status === 404) return null;
  if (!r.ok) throw Error('Link request failed');
  if (method === 'DELETE' && r.status === 204) return { success: true };
  return r.json();
}
export async function startLink() {
  if (!calendarAvailable()) throw Error('Linking unavailable');
  // Each attempt gets an independent owner. An unclaimed OAuth grant must
  // never become discoverable through the worker's actor lookup.
  const ownerKey = token(),
    state = token();
  const result = link.parse(
    await request('POST', 'link', {
      auth_config_id: process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID,
      user_id: salonCalendarOwner(ownerKey),
      callback_url:
        origin() + '/api/hugo-connect?state=' + state + '&user_id=' + salonCalendarOwner(ownerKey),
    }),
  );
  const expires = Math.min(Date.now() + 600000, Date.parse(result.expires_at));
  if (!(expires > Date.now())) throw Error('Expired');
  return { url: result.redirect_url, attempt: { ownerKey, state, expires, id: result.connected_account_id } };
}
async function verify(c: Connection) {
  const data = await request('GET', id.parse(c.id));
  if (data === null) return;
  const a = account.parse(data);
  if (
    a.id !== c.id ||
    a.user_id !== salonCalendarOwner(c.ownerKey) ||
    a.auth_config.id !== process.env.HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID
  )
    throw Error('Account mismatch');
  return a;
}
export async function finishLink(a: Attempt, q: URLSearchParams) {
  if (!calendarAvailable() || Date.now() >= a.expires) return false;
  const expected = {
    state: a.state,
    user_id: salonCalendarOwner(a.ownerKey),
    connected_account_id: a.id,
    status: 'success',
  };
  for (const [k, v] of Object.entries(expected))
    if (q.getAll(k).length !== 1 || !equal(q.get(k)!, v)) return false;
  try {
    const active = await verify(a);
    return active?.status === 'ACTIVE' && !active.is_disabled && !active.auth_config.is_disabled;
  } catch {
    return false;
  }
}
export async function disconnectLink(c: Connection) {
  if (!(await verify(c))) return;
  const result = await request('DELETE', c.id);
  if (result !== null && result.success !== true) throw Error('Disconnect failed');
}
