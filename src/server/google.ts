import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Plan } from '../planner';
import { allowed, db, owner, transaction, type Owner, type Thread } from './db';
import { mac, open, origin, PublicError, seal, token } from './config';

const calendarScope = 'https://www.googleapis.com/auth/calendar.app.created';
const calendars = 'https://www.googleapis.com/calendar/v3/calendars';
const redirectUri = () => origin() + '/api/google/callback';
const configured = () =>
  Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
    process.env.GOOGLE_CLIENT_SECRET?.trim() &&
    /^https:\/\/[^/]+$/.test(origin()),
  );

type Credentials = { access: string; refresh: string; expires: number };
type Connection = { calendar_id: string; credentials: Buffer };
type Receipt = { chat_id: string; plan_id: string; revision: number; event_id: string };

function credentialKey(calendarId: string) {
  return 'google-calendar:' + calendarId;
}

export async function googleStatus() {
  if (!configured()) return { configured: false, connected: false, error: false };
  const row = (await db().query('SELECT failed FROM google_calendar')).rows[0];
  return { configured: true, connected: !!row, error: !!row?.failed };
}

export async function googleStart(session: string) {
  if (!configured() || !session) throw new PublicError('Google Calendar is unavailable.', 503);
  const state = token();
  await transaction(async (c) => {
    const o = await owner(c, true);
    if (!o.account_id || !o.active || o.paused) throw new PublicError('Connect and resume Instagram first.');
    if ((await c.query('SELECT 1 FROM google_calendar')).rowCount)
      throw new PublicError('Disconnect the current Google calendar first.');
    await c.query(
      `INSERT INTO google_auth (state_digest,session_digest,expires_at) VALUES ($1,$2,now()+interval '10 minutes')
      ON CONFLICT(singleton) DO UPDATE SET state_digest=$1,session_digest=$2,expires_at=excluded.expires_at`,
      [mac('google-state', state), mac('google-session', session)],
    );
  });
  const verifier = mac('google-verifier', state);
  const query = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(),
    scope: calendarScope,
    access_type: 'offline',
    response_type: 'code',
    prompt: 'consent',
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + query;
}

async function request(url: string, options: RequestInit) {
  return fetch(url, { ...options, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
}

async function getTokens(exchange: Record<string, string>): Promise<Credentials> {
  const result = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      ...exchange,
    }),
  });
  if (!result.ok) throw Error('Google authorization failed');
  const data = await result.json();
  const refresh = data.refresh_token ?? exchange.refresh_token;
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    typeof refresh !== 'string' ||
    !refresh ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0 ||
    (data.scope !== undefined && !data.scope.split(' ').includes(calendarScope))
  )
    throw Error('Incomplete Google authorization');
  return { access: data.access_token, refresh, expires: Date.now() + data.expires_in * 1000 };
}

function calendarRequest(access: string, path: string, body?: object) {
  return request(calendars + path, {
    method: body ? 'POST' : 'DELETE',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
}

export async function googleCallback(session: string, state: string, code: string) {
  if (!configured() || !session || !state) return false;
  return transaction(async (c) => {
    const o = await owner(c, true);
    const attempt = await c.query(
      `DELETE FROM google_auth WHERE state_digest=$1 AND session_digest=$2
      AND expires_at>now()`,
      [mac('google-state', state), mac('google-session', session)],
    );
    if (!attempt.rowCount || !code || !o.active || !o.account_id || o.paused) return false;
    // Consume state on failure too. A single OAuth attempt must never provision two calendars.
    let credentials: Credentials;
    let id: string;
    try {
      credentials = await getTokens({
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri(),
        code_verifier: mac('google-verifier', state),
      });
      const result = await calendarRequest(credentials.access, '', {
        summary: 'IGbot',
        timeZone: o.timezone,
      });
      if (!result.ok) return false;
      id = (await result.json()).id;
      if (typeof id !== 'string' || !id || id === 'primary' || id === '.' || id === '..') return false;
    } catch {
      return false;
    }
    await c.query('INSERT INTO google_calendar(calendar_id,credentials) VALUES($1,$2)', [
      id,
      seal(credentialKey(id), credentials),
    ]);
    return true;
  });
}

export async function googleDisconnect() {
  const row = await transaction(async (c) => {
    await c.query('DELETE FROM google_auth');
    return (await c.query<Connection>('DELETE FROM google_calendar RETURNING calendar_id,credentials'))
      .rows[0];
  });
  if (!row) return;
  // Clear local access even if Google is down. Keep the user's calendar intact.
  try {
    const credentials = open<Credentials>(credentialKey(row.calendar_id), row.credentials);
    const res = await request('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token: credentials.refresh }),
    });
    if (!res.ok && res.status !== 400) throw Error();
  } catch {
    console.warn('Could not verify Google token revocation. Remove access from Google Account settings.');
  }
}

type Work = { remove: Receipt } | { create: Plan; chatId: string };
async function nextWork(c: PoolClient, o: Owner): Promise<Work | undefined> {
  await c.query('DELETE FROM google_events WHERE starts_at<=now()');
  const saved = (await c.query<Receipt>('SELECT chat_id,plan_id,event_id,revision FROM google_events')).rows;
  const threads = (
    await c.query<Thread>(`SELECT id,selected,is_group,muted,plans FROM threads
    WHERE NOT bot_approved AND NOT muted AND (plans<>'[]' OR EXISTS (SELECT 1 FROM google_events WHERE chat_id=threads.id))`)
  ).rows;
  let insertion: Work | undefined;
  for (const t of threads) {
    if (!allowed(o, t)) continue;
    const plans = t.plans.filter(
      (p) =>
        ['confirmed', 'checking', 'reconfirmed'].includes(p.status) && Date.parse(p.startsAt) > Date.now(),
    );
    const events = saved.filter((e) => e.chat_id === t.id);
    // Remove obsolete revisions before inserting replacements, including when
    // both changes happened between two worker runs.
    const stale = events.find((e) => !plans.some((p) => p.id === e.plan_id && p.revision === e.revision));
    if (stale) return { remove: stale };
    const create = plans.find((p) => !events.some((e) => e.plan_id === p.id));
    if (create && !insertion) insertion = { create, chatId: t.id };
  }
  return insertion;
}

async function apply(c: PoolClient, work: Work, calendarId: string, access: string) {
  const path = '/' + encodeURIComponent(calendarId) + '/events';
  if ('remove' in work) {
    const result = await calendarRequest(
      access,
      path + '/' + encodeURIComponent(work.remove.event_id) + '?sendUpdates=none',
    );
    if (!result.ok && ![404, 410].includes(result.status)) throw Error('Google deletion failed');
    await c.query('DELETE FROM google_events WHERE event_id=$1', [work.remove.event_id]);
    return;
  }
  const { chatId, create: plan } = work;
  // Lowercase hex satisfies Google Calendar's base32hex ID alphabet. A retry
  // uses the same ID if the remote insert succeeded before a local crash.
  const id = createHash('sha256')
    .update(JSON.stringify([calendarId, chatId, plan.id, plan.revision]))
    .digest('hex');
  const result = await calendarRequest(access, path + '?sendUpdates=none', {
    id,
    summary: plan.title,
    visibility: 'private',
    start: { dateTime: plan.startsAt, timeZone: plan.timeZone },
    end: { dateTime: new Date(Date.parse(plan.startsAt) + 3600000).toISOString(), timeZone: plan.timeZone },
  });
  if (!result.ok && result.status !== 409) throw Error('Google insertion failed');
  await c.query(
    `INSERT INTO google_events(chat_id,plan_id,revision,event_id,starts_at)
    VALUES ($1,$2,$3,$4,$5)`,
    [chatId, plan.id, plan.revision, id, plan.startsAt],
  );
}

export async function syncGoogleNext(): Promise<boolean> {
  if (!configured()) return false;
  return transaction(async (c) => {
    const o = await owner(c);
    if (!o.active || o.paused || !o.account_id) return false;
    const link = (
      await c.query<Connection>(`SELECT calendar_id,credentials FROM google_calendar
      WHERE retry_at<=now() FOR UPDATE SKIP LOCKED`)
    ).rows[0];
    if (!link) return false;
    const work = await nextWork(c, o);
    if (!work) return false;
    try {
      const key = credentialKey(link.calendar_id);
      let credentials = open<Credentials>(key, link.credentials);
      if (credentials.expires <= Date.now() + 60000) {
        credentials = await getTokens({ grant_type: 'refresh_token', refresh_token: credentials.refresh });
        await c.query('UPDATE google_calendar SET credentials=$1', [seal(key, credentials)]);
      }
      await apply(c, work, link.calendar_id, credentials.access);
      await c.query('UPDATE google_calendar SET failed=false,retry_at=now()');
    } catch {
      await c.query("UPDATE google_calendar SET failed=true,retry_at=now()+interval '1 minute'");
    }
    return true;
  });
}
