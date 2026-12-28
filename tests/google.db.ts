import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test, type TestContext } from 'node:test';
import { clearData, db, transaction } from '../src/server/db';
import {
  googleStart,
  googleCallback,
  googleDisconnect,
  googleStatus,
  syncGoogleNext,
} from '../src/server/google';

const schema = 'google_' + randomBytes(12).toString('hex');
const origin = 'https://pilot.example';
const scope = 'https://www.googleapis.com/auth/calendar.app.created';
const calendarRoot = 'https://www.googleapis.com/calendar/v3/calendars';
const calendarId = 'test@group.calendar.google.com';
const events = calendarRoot + '/' + encodeURIComponent(calendarId) + '/events';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const plan = {
  id: 'plan1',
  revision: 1,
  title: 'Lunch',
  startsAt: new Date(Date.now() + 3 * 86400000).toISOString(),
  timeZone: 'America/Vancouver',
  participants: ['owner', 'private-peer'],
  status: 'confirmed',
};
let created = false;

async function plans(...items: object[]) {
  await db().query('UPDATE threads SET plans=$1', [JSON.stringify(items)]);
}

function transport(t: TestContext) {
  const calls: { url: string; method: string; headers: Headers; body: Record<string, string> }[] = [];
  const responses: Response[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const body =
      options.body instanceof URLSearchParams
        ? Object.fromEntries(options.body)
        : JSON.parse(String(options.body || '{}'));
    calls.push({ url, headers: new Headers(options.headers), body, method: options.method || 'GET' });
    return responses.shift() ?? new Response(null, { status: 500 });
  });
  return { calls, responses };
}

async function authorize(t: TestContext, expires = 3600) {
  const mock = transport(t);
  const query = new URL(await googleStart('session')).searchParams;
  mock.responses.push(
    Response.json({
      scope,
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: expires,
    }),
    Response.json({ id: calendarId }),
  );
  assert(await googleCallback('session', query.get('state')!, 'code'));
  assert.equal(mock.calls.length, 2);
  mock.calls.length = 0;
  return mock;
}

describe('Google Calendar with isolated PostgreSQL and fake transport', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
      throw Error('TEST_DATABASE_URL must name a dedicated database ending in _test');
    url.searchParams.set('options', '-c search_path=' + schema);
    Object.assign(process.env, {
      DATABASE_URL: url.href,
      APP_ORIGIN: origin,
      APP_SECRET: randomBytes(32).toString('hex'),
      APPROVED_SCOPE: 'pilot',
    });
    const check = await db().query(
      "SELECT current_database() AS name,current_setting('search_path') AS path",
    );
    assert.equal(check.rows[0].name, url.pathname.slice(1));
    assert.equal(check.rows[0].path, schema);
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    for (const file of ['schema', 'google']) {
      await db().query(await readFile(new URL('../scripts/' + file + '.sql', import.meta.url), 'utf8'));
    }
  });
  after(async () => {
    try {
      if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      if (created) await db().end();
    }
  });
  beforeEach(async () => {
    Object.assign(process.env, { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' });
    await transaction(clearData);
    await db().query(`UPDATE organizer SET account_id='test',active=true,enabled_at=now();
    INSERT INTO threads(id,name,is_group,selected) VALUES('dm','Private friend',false,true)`);
  });

  test('credentials are optional and live access requires a connected organizer', async (t) => {
    const { calls } = transport(t);
    delete process.env.GOOGLE_CLIENT_SECRET;
    assert.deepEqual(await googleStatus(), { configured: false, connected: false, error: false });
    assert.equal(await syncGoogleNext(), false);
    await assert.rejects(googleStart('session'));
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    await db().query('UPDATE organizer SET active=false');
    await assert.rejects(googleStart('session'));
    assert.equal(calls.length, 0);
  });

  test('one-time state, PKCE, offline app-only authorization and encrypted storage', async (t) => {
    const { calls, responses } = transport(t);
    const url = new URL(await googleStart('session'));
    const q = url.searchParams;
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(q.get('scope'), scope);
    assert.equal(q.get('redirect_uri'), origin + '/api/google/callback');
    assert.equal(q.get('access_type'), 'offline');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert(!url.href.includes('client-secret'));
    const state = q.get('state')!;
    assert.equal(await googleCallback('other', state, 'code'), false);
    assert.equal(await googleCallback('session', 'bad-state', 'code'), false);
    assert.equal(calls.length, 0);
    responses.push(
      Response.json({
        scope,
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_in: 3600,
      }),
      Response.json({ id: calendarId }),
    );
    assert(await googleCallback('session', state, 'code'));
    assert.equal(await googleCallback('session', state, 'code'), false);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, tokenUrl);
    assert.equal(
      createHash('sha256').update(calls[0].body.code_verifier).digest('base64url'),
      q.get('code_challenge'),
    );
    assert.equal(calls[1].url, calendarRoot);
    assert.deepEqual(calls[1].body, { summary: 'IGbot', timeZone: plan.timeZone });
    assert.deepEqual(await googleStatus(), { configured: true, connected: true, error: false });
    const { credentials } = (await db().query('SELECT credentials FROM google_calendar')).rows[0];
    assert(!credentials.includes('refresh-token') && !credentials.includes('access-token'));
    await assert.rejects(googleStart('session'));
  });

  test('denial, expiry and incomplete permissions fail closed', async (t) => {
    const { calls, responses } = transport(t);
    const start = async () => new URL(await googleStart('session')).searchParams.get('state')!;
    const expired = await start();
    await db().query("UPDATE google_auth SET expires_at=now()-interval '1 minute'");
    assert.equal(await googleCallback('session', expired, 'code'), false);
    const denied = await start();
    assert.equal(await googleCallback('session', denied, ''), false);
    assert.equal(await googleCallback('session', denied, 'code'), false);
    assert.equal(calls.length, 0);
    responses.push(
      Response.json({ scope: 'profile', expires_in: 3600, refresh_token: 'fake', access_token: 'fake' }),
    );
    assert.equal(await googleCallback('session', await start(), 'code'), false);
    assert.equal(calls.length, 1);
    assert(!(await googleStatus()).connected);
  });

  test('one private one-hour event per revision, no attendees or repeated inserts', async (t) => {
    const { calls, responses } = await authorize(t);
    await plans(
      plan,
      { ...plan, id: 'pending', status: 'confirming' },
      { ...plan, id: 'old', startsAt: new Date(0).toISOString() },
    );
    responses.push(Response.json({}));
    await Promise.all([syncGoogleNext(), syncGoogleNext()]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, events + '?sendUpdates=none');
    assert.equal(calls[0].method, 'POST');
    const { id } = calls[0].body;
    assert.match(id, /^[0-9a-v]{5,1024}$/);
    assert.deepEqual(calls[0].body, {
      id,
      summary: 'Lunch',
      visibility: 'private',
      start: { dateTime: plan.startsAt, timeZone: plan.timeZone },
      end: { dateTime: new Date(Date.parse(plan.startsAt) + 3600000).toISOString(), timeZone: plan.timeZone },
    });
    // Even if the user removed the event in Google Calendar, the receipt remains authoritative.
    await plans({ ...plan, status: 'checking' });
    assert.equal(await syncGoogleNext(), false);
    await plans({ ...plan, status: 'reconfirmed' });
    assert.equal(await syncGoogleNext(), false);
    assert.equal(calls.length, 1);
    await plans({ ...plan, revision: 2, startsAt: new Date(Date.now() + 6 * 86400000).toISOString() });
    responses.push(new Response(null, { status: 410 }), Response.json({}));
    assert(await syncGoogleNext());
    assert.equal(calls[1].method, 'DELETE');
    assert.equal(calls[1].url, events + '/' + id + '?sendUpdates=none');
    assert(await syncGoogleNext());
    assert.notEqual(calls[2].body.id, id);
    await plans({ ...plan, revision: 3, status: 'declined' });
    responses.push(new Response(null, { status: 204 }));
    assert(await syncGoogleNext());
    assert.equal(calls[3].method, 'DELETE');
    assert.equal(calls[3].url, events + '/' + calls[2].body.id + '?sendUpdates=none');
    assert.equal(await syncGoogleNext(), false);
  });

  test('pause and mute stop sync, expired credentials refresh, cancellations remove events and disconnect revokes', async (t) => {
    const { calls, responses } = await authorize(t, 10);
    await plans(plan);
    await db().query('UPDATE organizer SET paused=true');
    assert.equal(await syncGoogleNext(), false);
    await db().query('UPDATE organizer SET paused=false;UPDATE threads SET muted=true');
    assert.equal(await syncGoogleNext(), false);
    assert.equal(calls.length, 0);
    await db().query('UPDATE threads SET muted=false');
    responses.push(Response.json({ access_token: 'fresh', expires_in: 3600 }), Response.json({}));
    assert(await syncGoogleNext());
    assert.equal(calls[0].body.refresh_token, 'refresh-token');
    assert.equal(calls[1].headers.get('authorization'), 'Bearer fresh');
    await plans({ ...plan, status: 'cancelled' });
    responses.push(new Response(null, { status: 204 }), new Response(null, { status: 200 }));
    assert(await syncGoogleNext());
    assert.equal(calls[2].method, 'DELETE');
    await googleDisconnect();
    assert.equal(calls[3].url, 'https://oauth2.googleapis.com/revoke');
    assert.equal(calls[3].body.token, 'refresh-token');
    assert.equal((await googleStatus()).connected, false);
    assert.equal(await syncGoogleNext(), false);
  });

  test('retry is delayed, reuses the event ID and accepts a remote duplicate', async (t) => {
    const { calls, responses } = await authorize(t);
    await plans(plan);
    responses.push(new Response(null, { status: 503 }), new Response(null, { status: 409 }));
    assert(await syncGoogleNext());
    assert.equal((await googleStatus()).error, true);
    assert.equal(await syncGoogleNext(), false);
    await db().query('UPDATE google_calendar SET retry_at=now()');
    assert(await syncGoogleNext());
    assert.equal(calls[1].body.id, calls[0].body.id);
    assert.equal((await googleStatus()).error, false);
    assert.equal(await syncGoogleNext(), false);
    await transaction(clearData);
    for (const table of ['google_calendar', 'google_events', 'google_auth']) {
      assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
    }
  });
});
