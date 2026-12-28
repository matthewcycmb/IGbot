// Isolated PostgreSQL admission ledger. All Graph responses are local fixtures.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, mock, test } from 'node:test';
import { mac } from '../src/server/config';
import { allowed, clearData, controlDb, db, owner, transaction, type Thread } from '../src/server/db';
import { enforcementStatus } from '../src/server/enforcement';
import { MetaError, metaFields, metaRoutes } from '../src/server/meta-client';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { checkMetaRoute, ingestMeta, metaRecipient, metaStatus } from '../src/server/meta-routing';
import {
  graph,
  MetaAdmissionHold,
  metaRouteName,
  recordGraphFailure,
  metaTextLimit,
} from '../src/server/meta-transport';

const schema = 'meta_limits_' + randomBytes(10).toString('hex');
const metaId = '17841400000000001',
  app = '120001',
  peer = '9007199254740993';
const handle = 'hugothedog.co',
  token = randomBytes(32).toString('hex');
const calls: string[] = [];
const active = new Date(Date.now() - 60_000);
let created = false;
let next: Response | undefined;
async function graphFetch(input: string | URL, init: RequestInit = {}) {
  const url = new URL(input);
  assert.equal(url.origin, 'https://graph.facebook.com');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token);
  const path = init.method + ' ' + url.pathname;
  calls.push(path);
  if (next) {
    const response = next;
    next = undefined;
    return response;
  }
  if (path === 'POST /v27.0/' + metaId + '/messages')
    return Response.json({ recipient_id: peer, message_id: 'mid-' + calls.length });
  if (path === 'GET /v27.0/' + metaId + '/conversations')
    return Response.json({
      data: [{ id: 'conversation', participants: { data: [{ id: metaId }, { id: peer }] } }],
    });
  if (path === 'GET /v27.0/conversation')
    return Response.json({
      id: 'conversation',
      messages: {
        data: [
          {
            id: 'mid-a',
            created_time: active.toISOString(),
            message: 'hello',
            from: { id: peer },
            to: { data: [{ id: metaId }] },
          },
        ],
      },
    });
  if (path === 'GET /v27.0/me/assigned_instagram_accounts')
    return Response.json({ data: [{ id: metaId, username: handle }] });
  if (path === 'GET /v27.0/' + metaId + '/subscribed_apps')
    return Response.json({ data: [{ id: app, subscribed_fields: metaFields }] });
  assert.fail('Unexpected request');
}
const held = (e: unknown) => e instanceof MetaAdmissionHold && e.kind === 'rate_limit' && !!e.retryAfter;
const error = (kind: MetaError['kind']) => (e: unknown) => e instanceof MetaError && e.kind === kind;

async function privateChat() {
  const at = new Date().toISOString();
  assert(
    await ingestMeta([
      { accountId: metaId, senderId: peer, at, id: 'new', eventId: 'event', kind: 'new', text: 'hello' },
    ]),
  );
  const t = (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [metaChatId(metaId, peer)]))
    .rows[0];
  const recipient = () => transaction(async (c) => metaRecipient(c, await owner(c), t));
  assert.equal((await recipient()).id, peer);
  return { t, recipient };
}

// Failure control writes must survive a delivery transaction rollback.
async function failedSend(status: number, code: number, kind: MetaError['kind']) {
  next = Response.json({ error: { code, message: token } }, { status });
  await assert.rejects(
    transaction(async (c) => {
      const o = await owner(c, 'share');
      try {
        await graph(o).send(peer, 'hello', undefined, active);
      } catch (e) {
        await recordGraphFailure(o, e);
        throw e;
      }
    }),
    error(kind),
  );
  assert.equal(calls.length, 1);
}

describe('Meta DM admission and delivery safeguards', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/[\w-]+_test$/.test(url.pathname)
    )
      throw Error('Use a local database ending in _test');
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env = {
      NODE_ENV: 'test',
      DATABASE_URL: url.href,
      APP_SECRET: randomBytes(32).toString('hex'),
      APP_ORIGIN: 'https://bot.example',
      APPROVED_SCOPE: 'bot',
      IGBOT_DIRECT_MESSAGES: '1',
      BOT_HANDLE: handle,
      META_LOGIN: 'unified',
      META_DM_MODE: 'active',
      META_IG_ACCOUNT_ID: metaId,
      META_IG_APP_ID: app,
      META_IG_ACCESS_TOKEN: token,
      META_APP_SECRET: randomBytes(32).toString('hex'),
      META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
    };
    mock.method(globalThis, 'fetch', graphFetch);
    const result = (
      await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")
    ).rows[0];
    assert.deepEqual(result, { name: url.pathname.slice(1), path: schema });
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    for (const pool of [db(), controlDb()])
      assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    mock.restoreAll();
    if (!created) return;
    try {
      await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  beforeEach(async () => {
    next = undefined;
    calls.length = 0;
    await transaction(async (c) => {
      await clearData(c);
      await c.query('DELETE FROM bot_provider_calls; DELETE FROM bot_meta_invalid');
      await c.query(
        `UPDATE organizer SET active=true,account_id='uni',self_id='self',bot_handle=$1,
        bot_direct_since=now()-interval '2 days',enabled_at=now()-interval '2 days'`,
        [handle],
      );
      const binding = metaBinding(await owner(c));
      assert(binding);
      await c.query(
        `UPDATE organizer SET meta_dm_key=$1,meta_probe_key=$1,meta_credential=$2,meta_checked_at=now(),
        meta_dm_since=now()-interval '2 days',meta_probe_at=now()`,
        [binding, mac('meta-credential', token)],
      );
    });
  });

  test('explicit 300/s setting keeps 30 reminder slots and cannot silently raise other routes', async () => {
    process.env.META_TEXT_SEND_RPS = '300';
    try {
      assert.equal(metaTextLimit(true), 300);
      assert.equal(metaTextLimit(false), 270);
      const o = await owner();
      await graph(o).send(peer, 'first', undefined, active);
      await db().query(`INSERT INTO bot_provider_calls(account_key,route,status,completed_at)
        SELECT account_key,route,200,now() FROM bot_provider_calls CROSS JOIN generate_series(1,269)`);
      await assert.rejects(graph(o).send(peer, 'held', undefined, active), held);
      await graph(o, true).send(peer, 'reserved', undefined, active);
      assert.equal(calls.length, 2);
      process.env.META_LOGIN = 'instagram';
      assert.equal(metaTextLimit(true), 100);
      process.env.META_LOGIN = 'unified';
      process.env.META_TEXT_SEND_RPS = '301';
      assert.equal(metaTextLimit(true), 100);
    } finally {
      delete process.env.META_TEXT_SEND_RPS;
      process.env.META_LOGIN = 'unified';
    }
  });

  test('native typing shares the send bucket and yields first to replies and reminders', async () => {
    const o = await owner();
    await graph(o).typing(peer, active, true);
    await db().query(`INSERT INTO bot_provider_calls(account_key,route,status,started_at)
      SELECT account_key,route,200,now() FROM bot_provider_calls CROSS JOIN generate_series(1,44)`);
    await assert.rejects(graph(o).typing(peer, active, false), held);
    await graph(o).send(peer, 'hello', undefined, active);
    await graph(o, true).send(peer, 'due', undefined, active);
    assert.equal(calls.length, 3);
    await assert.rejects(graph(o).typing(peer, new Date(0), true), error('window'));
    await assert.rejects(
      graph(o).typing(peer, active, true, () => false),
      error('window'),
    );
    assert.equal(calls.length, 3);
  });
  test('concurrent workers share the 90 ordinary sends and ten reserved reminder slots per second', async () => {
    const o = await owner();
    const send = (reminder = false) => graph(o, reminder).send(peer, 'hello', undefined, active);
    await send();
    // Seed 88 completed calls using the real bucket, then race for the last slot.
    await db().query(`INSERT INTO bot_provider_calls(account_key,route,status,completed_at)
      SELECT account_key,route,200,now() FROM bot_provider_calls CROSS JOIN generate_series(1,88)`);
    const race = await Promise.allSettled([send(), send(), send()]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of race) if (r.status === 'rejected') assert(held(r.reason));
    await Promise.all(Array.from({ length: 10 }, () => send(true)));
    await assert.rejects(send(true), held);
    await assert.rejects(send(), held);
    assert.equal(calls.length, 12);
    const {
      rows: [usage],
    } = await db().query(
      `SELECT count(*) FILTER (WHERE status=200)::int AS sent,
      count(*) FILTER (WHERE status=200 AND reminder)::int AS reserved,
      count(*) FILTER (WHERE held AND status IS NULL)::int AS blocked FROM bot_provider_calls WHERE route=$1`,
      [metaRouteName(metaRoutes.send)],
    );
    assert.deepEqual(usage, { sent: 100, reserved: 10, blocked: 4 });
    await db().query("UPDATE bot_provider_calls SET started_at=now()-interval '2 seconds'");
    await send();
    assert.equal(calls.length, 13);
  });

  test('a rejected DM records numeric diagnostics without logging content, IDs or credentials', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    next = Response.json(
      { error: { code: 100, error_subcode: 2534037, message: token + peer } },
      { status: 400 },
    );
    await assert.rejects(
      graph(await owner()).send(peer, 'private message', undefined, active),
      error('invalid'),
    );
    assert.deepEqual(
      warn.mock.calls.map((c) => c.arguments),
      [['Hugo Meta send rejected', { status: 400, kind: 'invalid', code: 100, subcode: 2534037 }]],
    );
    assert.equal(calls.length, 1);
  });

  test('conversation resolution and message expansion share two calls per second independently of sends', async () => {
    const o = await owner();
    assert.equal((await graph(o).history(peer))[0].text, 'hello');
    await assert.rejects(graph(o).history('1234'), held);
    assert.equal(calls.length, 2);
    const ledger = (await db().query('SELECT route,held FROM bot_provider_calls ORDER BY id')).rows;
    assert.deepEqual(ledger, [
      { route: metaRouteName(metaRoutes.conversations), held: false },
      { route: metaRouteName(metaRoutes.conversation), held: false },
      { route: metaRouteName(metaRoutes.conversations), held: true },
    ]);
    await graph(o).send(peer, 'hello', undefined, active);
    assert.equal(calls.length, 3);
    await db().query("UPDATE bot_provider_calls SET started_at=now()-interval '2 seconds'");
    assert.equal((await graph(o).history(peer)).length, 1);
  });

  for (const [status, code] of [
    [429, 4],
    [400, 613],
  ]) {
    test(
      'HTTP ' + status + ' Graph code ' + code + ' respects Retry-After across workers and reminder priority',
      async () => {
        const o = await owner();
        next = Response.json(
          { error: { code, message: token } },
          { status, headers: { 'Retry-After': '120' } },
        );
        await assert.rejects(graph(o).send(peer, 'hello', undefined, active), error('rate_limit'));
        for (const reminder of [true, false])
          await assert.rejects(
            graph(o, reminder).send(peer, 'again', undefined, active),
            (e: unknown) => held(e) && e instanceof MetaError && e.retryAfter! > 110 && e.retryAfter! <= 120,
          );
        assert.equal(calls.length, 1);
        const ledger = (await db().query('SELECT * FROM bot_provider_calls ORDER BY id')).rows;
        assert.equal(ledger[0].status, status);
        assert(ledger[0].retry_at > ledger[0].completed_at);
        assert(![token, peer, metaId].some((id) => JSON.stringify(ledger).includes(id)));
        assert.equal(ledger.filter((row) => row.held).length, 2);
        await db().query(
          "UPDATE bot_provider_calls SET retry_at=now()-interval '1 second' WHERE retry_at IS NOT NULL",
        );
        await graph(o).send(peer, 'hello', undefined, active);
        assert.equal(calls.length, 2);
      },
    );
  }

  test('a revoked credential blocks the bound recipient until assignment and subscription are verified again', async () => {
    const { recipient } = await privateChat();
    await failedSend(401, 190, 'auth');
    assert.deepEqual((await db().query('SELECT credential FROM bot_meta_invalid')).rows, [
      { credential: mac('meta-credential', token) },
    ]);
    const o = await owner();
    assert.equal(o.paused, false);
    const status = await metaStatus(o);
    assert.equal(status.route, 'meta');
    assert.equal(status.issue, 'auth');
    await assert.rejects(recipient(), MetaError);
    next = Response.json({ data: [{ id: metaId, username: 'another.account' }] });
    await checkMetaRoute();
    await assert.rejects(recipient(), MetaError);
    assert.equal((await db().query('SELECT 1 FROM bot_meta_invalid')).rowCount, 1);
    await checkMetaRoute();
    assert.deepEqual(calls.slice(1), [
      'GET /v27.0/me/assigned_instagram_accounts',
      'GET /v27.0/me/assigned_instagram_accounts',
      'GET /v27.0/' + metaId + '/subscribed_apps',
    ]);
    assert.equal((await recipient()).id, peer);
    assert.equal((await db().query('SELECT 1 FROM bot_meta_invalid')).rowCount, 0);
  });

  test('recipient lookup refuses expired, missing and pre-authorization windows', async () => {
    const { t, recipient } = await privateChat();
    await db().query("UPDATE bot_meta_windows SET inbound_at=clock_timestamp()-interval '24 hours'");
    await assert.rejects(recipient(), error('window'));
    t.started_at = new Date(Date.now() - 60_000);
    await db().query("UPDATE bot_meta_windows SET inbound_at=now()-interval '2 minutes'");
    await assert.rejects(recipient(), error('window'));
    await db().query('DELETE FROM bot_meta_windows');
    await assert.rejects(recipient(), error('window'));
    assert.equal(calls.length, 0);
  });

  test('an enforcement pause survives rollback and prevents even previously admitted workers from starting new requests', async () => {
    const { t } = await privateChat();
    const stale = await owner();
    assert(allowed(stale, t));
    await failedSend(400, 368, 'restriction');
    assert.equal((await enforcementStatus())?.reason, 'restriction');
    const current = await owner();
    assert(current.paused && current.enforced);
    assert(!allowed(current, t));
    await assert.rejects(graph(stale, true).send(peer, 'reminder', undefined, active), error('unavailable'));
    await assert.rejects(graph(stale).identity(), error('unavailable'));
    assert.equal(calls.length, 1);
  });
});
