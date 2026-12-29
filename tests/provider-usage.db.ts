import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { CapacityHeld, ProviderError, providerRoutes, type ProviderRoute } from '../src/provider';
import { mac } from '../src/server/config';
import { controlDb, db, transaction } from '../src/server/db';
import { enforcementActive, enforcementStatus } from '../src/server/enforcement';
import { historyRetryAt, Instagram } from '../src/server/instagram';
import { control } from '../src/server/account';
import { providerUsage, withEnforcementReview, withReminderCapacity } from '../src/server/provider-usage';

const schema = 'usage_' + randomBytes(12).toString('hex');
const bot = 'private-account';
const thread = 'private-chat';
const message = 'private-text';
let api: Instagram;
let created = false;

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
    throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APPROVED_SCOPE = 'bot';
  api = new Instagram('private-key');
  process.env.APP_SECRET = randomBytes(32).toString('hex');
  process.env.OPENAI_API_KEY = 'private-fake';
  for (const pool of [db(), controlDb()]) {
    const {
      rows: [check],
    } = await pool.query("SELECT current_database() AS name, current_setting('search_path') AS path");
    assert.equal(check.name, url.pathname.slice(1));
    assert.equal(check.path, schema);
  }
  await db().query('CREATE SCHEMA ' + schema);
  created = true;
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  await db().query('UPDATE organizer SET account_id=$1,active=true', [bot]);
  await db().query(
    "INSERT INTO threads(id,name,is_group,selected,bot_approved) VALUES($1,'crew',true,true,true)",
    [thread],
  );
});
after(async () => {
  if (!created) return;
  try {
    await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await controlDb().end();
    await db().end();
  }
});

beforeEach(async () => {
  await db().query(
    'DELETE FROM bot_provider_calls; DELETE FROM bot_history_limits; DELETE FROM bot_enforcement; DELETE FROM deliveries',
  );
  await db().query('UPDATE organizer SET meta_dm_key=NULL; UPDATE threads SET muted=false,stopped=false');
  await db().query('DELETE FROM threads WHERE id<>$1', [thread]);
});
const account = { id: bot, provider: 'instagram', status: 'running', user_id: 'private-user' };
const summary = async (endpoint: ProviderRoute) =>
  (await providerUsage()).find((s) => s.route === providerRoutes[endpoint])!;
const send = () => api.send(bot, thread, message);
const sent = () => Response.json({ message_id: 'private-receipt' });
const rate = (remaining: number) => ({
  'X-RateLimit-Limit': '50',
  'X-RateLimit-Remaining': String(remaining),
  'X-RateLimit-Reset': '50',
});

test('every runtime route uses the same ledger with static labels, including attachment downloads', async (t) => {
  const replies = [
    Response.json({ link: 'https://auth.unipile.com/private-link' }),
    Response.json({
      object: 'AuthenticationCheckpoint',
      intent_id: 'private-intent',
      checkpoint: {
        type: 'UNILOGIN',
        extension_code: 'ABCD-EFGH-2345',
        extension_code_expires_at: new Date(Date.now() + 60000),
        expires_at: new Date(Date.now() + 60000),
      },
    }),
    Response.json(account),
    Response.json({ data: [] }),
    Response.json({ id: thread, type: 'group', name: message, is_readonly: false }),
    Response.json({ data: [] }),
    Response.json({ data: [] }),
    new Response(null, { status: 404 }),
    Response.json({ object: 'ComposingSet' }),
    Response.json({ object: 'MessagePinUpdated' }),
    sent(),
    Response.json({ success: true }),
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift()!);
  await api.authLink('https://example.invalid', 'private-state');
  await api.pairExtension('private-state');
  await api.account(bot);
  await api.chats(bot, 'private-cursor');
  await api.chat(bot, thread);
  await api.messages(bot, thread);
  await api.reactions(bot, thread, message);
  await api.voiceText(bot, {
    id: message,
    chatId: thread,
    senderId: 'private-user',
    self: false,
    text: message,
    at: new Date().toISOString(),
    voice: { id: 'private-audio' },
  });
  await api.typing(bot, thread);
  await api.pinMessage(bot, thread, message, true);
  await send();
  await api.remove(bot);
  assert.equal(replies.length, 0);
  const usage = await providerUsage();
  assert.equal(usage.length, 12);
  for (const q of usage) {
    assert.equal(q.day, 1, q.route);
    assert.equal(q.minute, 1, q.route);
    assert.equal(q.failures, q.route === providerRoutes.attachment ? 1 : 0);
  }
  assert(!JSON.stringify((await db().query('SELECT * FROM bot_provider_calls')).rows).includes('private-'));
});

test('concurrent regular work cannot consume the last five sends, even with every main pool client busy', async (t) => {
  const client = t.mock.method(globalThis, 'fetch', async () => sent());
  const occupied = await Promise.all(Array.from({ length: 6 }, () => db().connect()));
  try {
    const wave = await Promise.allSettled(Array.from({ length: 60 }, send));
    assert.equal(wave.filter((r) => r.status === 'fulfilled').length, 45);
    assert.equal(wave.filter((r) => r.status === 'rejected' && r.reason instanceof CapacityHeld).length, 15);
    const due = await Promise.allSettled(Array.from({ length: 6 }, () => withReminderCapacity(send)));
    assert.equal(due.filter((r) => r.status === 'fulfilled').length, 5);
    assert.equal(due.filter((r) => r.status === 'rejected' && r.reason instanceof CapacityHeld).length, 1);
    const q = await summary('send');
    assert.equal(q.day, 50);
    assert.equal(q.reminders, 5);
    assert.equal(q.held, 16);
    assert.equal(client.mock.calls.length, 50);
    await api.send('independent', thread, message);
  } finally {
    for (const c of occupied) c.release();
  }
  await db().query("UPDATE bot_provider_calls SET started_at=now()-interval '25 hours'");
  await send();
  assert.equal((await summary('send')).day, 1);
});

test('reserve grows for imminent reminders, protects every delivery prerequisite and honours daily limits', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));
  await db().query(
    `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
    SELECT $1,i::text,0,'chat_reminder',now()+interval '10 seconds' FROM generate_series(1,7) AS i`,
    [thread],
  );
  for (const endpoint of ['account', 'chat', 'messages', 'reactions', 'send'] as const) {
    await db().query(
      `INSERT INTO bot_provider_calls(route,account_key,status,completed_at)
      SELECT $1,$2,200,now() FROM generate_series(1,43)`,
      [providerRoutes[endpoint], mac('provider-quota', bot)],
    );
  }
  await assert.rejects(api.account(bot), CapacityHeld);
  await assert.rejects(api.chat(bot, thread), CapacityHeld);
  await assert.rejects(api.messages(bot, thread), CapacityHeld);
  await assert.rejects(api.reactions(bot, thread, message), CapacityHeld);
  await assert.rejects(send(), CapacityHeld);
  assert.equal(await historyRetryAt(bot), undefined);
  await withReminderCapacity(() => api.messages(bot, thread));
  await withReminderCapacity(() => api.reactions(bot, thread, message));
  await db().query(
    `INSERT INTO bot_provider_calls(route,account_key,status,started_at,completed_at)
    SELECT $1,$2,200,now()-interval '2 hours',now()-interval '2 hours' FROM generate_series(1,2700)`,
    [providerRoutes.messages, mac('provider-quota', bot)],
  );
  await db().query('DELETE FROM deliveries');
  await assert.rejects(api.messages(bot, thread), CapacityHeld);
  await withReminderCapacity(() => api.messages(bot, thread));
});

test('an ordinary hold waits until enough reserved slots have expired, even across daily resets', async (t) => {
  const client = t.mock.method(globalThis, 'fetch', async () => sent());
  for (const [count, age, minimum] of [
    [45, 0, 55],
    [2700, 3600, 82795],
  ]) {
    await db().query('DELETE FROM bot_provider_calls');
    await db().query(
      `INSERT INTO bot_provider_calls(route,account_key,status,started_at,completed_at)
       SELECT $1,$2,200,now()-(CASE WHEN i<=5 THEN $3::int ELSE $4::int END)*interval '1 second',now()
       FROM generate_series(1,$5::int) AS i`,
      [providerRoutes.send, mac('provider-quota', bot), age ? 86397 : 57, age, count + 5],
    );
    await assert.rejects(send(), (e) => e instanceof CapacityHeld && (e.retryAfter ?? 0) > minimum);
    await db().query(
      "DELETE FROM bot_provider_calls WHERE started_at < now()-($1::int+5)*interval '1 second'",
      [age],
    );
    await assert.rejects(send(), CapacityHeld);
    await withReminderCapacity(send);
  }
  assert.equal(client.mock.calls.length, 2);
});

test('latest valid counters protect capacity across clients, ignore cache hits, and never persist local holds as 429s', async (t) => {
  const replies = [
    Response.json({ data: [] }, { headers: rate(6) }),
    Response.json({ data: [] }, { headers: { ...rate(0), 'X-Cache': 'HIT' } }),
    Response.json({ data: [] }, { headers: rate(5) }),
    Response.json(
      { type: 'api/too_many_requests' },
      { status: 429, headers: { ...rate(0), 'Retry-After': '45' } },
    ),
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift()!);
  const read = () => new Instagram('mock').messages(bot, thread);
  await read();
  await read();
  assert.equal((await summary('messages')).remaining, 6);
  await read();
  await assert.rejects(read(), CapacityHeld);
  assert.equal(await historyRetryAt(bot), undefined);
  await assert.rejects(withReminderCapacity(read), ProviderError);
  assert(await historyRetryAt(bot));
  assert.equal(await enforcementActive(), false);
  const q = await summary('messages');
  assert.equal(q.allowance, 50);
  assert.equal(q.remaining, 0);
  assert.equal(q.cached, 1);
  assert.equal(q.day, 4);
  assert.equal(q.held, 1);
  assert.equal(q.throttled, 1);
  assert.equal(q.failures, 1);
});

test('only structured restriction signals for the linked account commit a pause across a failed caller transaction', async (t) => {
  let type = 'provider/resource_not_found';
  const fixture = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ type, detail: 'provider/account_warning' }, { status: 403 }),
  );
  await assert.rejects(send(), ProviderError);
  assert.equal(await enforcementActive(), false);
  type = 'provider/account_restricted';
  await assert.rejects(api.send('unlinked', thread, message), ProviderError);
  assert.equal(await enforcementActive(), false);
  for (const [code, reason] of [
    ['provider/account_restricted', 'restriction'],
    ['provider/unknown_authentication_context', 'challenge'],
    ['provider/account_warning', 'warning'],
    ['provider/too_many_requests', 'provider_limit'],
  ]) {
    type = code;
    await assert.rejects(
      transaction(async (c) => {
        await c.query('SELECT * FROM organizer FOR UPDATE');
        await send();
      }),
      ProviderError,
    );
    assert.equal((await enforcementStatus())?.reason, reason);
    const before = fixture.mock.calls.length;
    await assert.rejects(withReminderCapacity(send), ProviderError);
    assert.equal(fixture.mock.calls.length, before);
    await db().query('DELETE FROM bot_enforcement');
  }
});

test('a confirmed account lock pauses sends, and a successful status refresh does not clear it', async (t) => {
  let locked = true;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...account, is_locked: locked }));
  assert.equal((await api.account(bot)).restriction, true);
  assert.equal((await enforcementStatus())?.reason, 'account_locked');
  locked = false;
  await db().query(
    `INSERT INTO bot_provider_calls(route,account_key,status,completed_at)
      SELECT $1,$2,200,now() FROM generate_series(1,45)`,
    [providerRoutes.account, mac('provider-quota', bot)],
  );
  await assert.rejects(api.account(bot), ProviderError);
  await assert.rejects(
    withReminderCapacity(() => api.account(bot)),
    ProviderError,
  );
  await assert.rejects(withEnforcementReview(send), ProviderError);
  assert.equal((await withEnforcementReview(() => api.account(bot))).active, true);
  assert.equal((await summary('account')).reminders, 0);
  assert(await enforcementActive());
  await assert.rejects(send(), ProviderError);
});

test('network errors count with no raw details, and provider 429 headers are not trusted for automatic retries', async (t) => {
  let fail = true;
  t.mock.method(globalThis, 'fetch', async () => {
    if (fail) throw Error('private-network-details');
    return Response.json({ type: 'provider/too_many_requests' }, { status: 429, headers: rate(49) });
  });
  await assert.rejects(send(), ProviderError);
  fail = false;
  await assert.rejects(send(), ProviderError);
  assert.equal((await enforcementStatus())?.reason, 'provider_limit');
  const q = await summary('send');
  assert.equal(q.failures, 2);
  assert.equal(q.throttled, 1);
  assert.equal(q.remaining, null);
  assert(!JSON.stringify((await db().query('SELECT * FROM bot_provider_calls')).rows).includes('private-'));
});

test('out-of-order headers do not reopen the reminder reserve', async (t) => {
  let ready!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const i = ++calls;
    if (i === 1) {
      ready();
      await wait;
    }
    return Response.json({ message_id: 'sent' }, { headers: rate(7 - i) });
  });
  const slow = send();
  await started;
  try {
    await send();
  } finally {
    release();
  }
  await slow;
  await assert.rejects(send(), CapacityHeld);
  await withReminderCapacity(send);
  assert.equal(calls, 3);
});

test('only an API throttle may establish a history retry window', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { type: 'provider/too_many_requests' },
      { status: 429, headers: { ...rate(0), 'Retry-After': '60' } },
    ),
  );
  await assert.rejects(
    api.messages(bot, thread),
    (error) => error instanceof ProviderError && error.status === 429 && !error.retryAfter,
  );
  assert.equal(await historyRetryAt(bot), undefined);
  assert.equal((await enforcementStatus())?.reason, 'provider_limit');
});

test('only a documented pre-dispatch API rejection allows retrying a send', async (t) => {
  const limited = (type: string) =>
    Response.json({ type }, { status: 429, headers: { ...rate(0), 'Retry-After': '10' } });
  const client = t.mock.method(globalThis, 'fetch', async () => limited('api/too_many_requests'));
  await assert.rejects(send(), (e) => e instanceof CapacityHeld && e.retryAfter === 50);
  await assert.rejects(
    api.messages('other', thread),
    (e) => e instanceof ProviderError && e.retryAfter === 50,
  );
  assert((await historyRetryAt('other'))!.getTime() > Date.now() + 45000);
  client.mock.mockImplementation(async () => limited('unexpected'));
  await assert.rejects(
    api.send('unknown', thread, message),
    (e) => e instanceof ProviderError && !(e instanceof CapacityHeld),
  );
  await assert.rejects(
    api.chat('unknown', thread),
    (e) => e instanceof CapacityHeld && (e.retryAfter ?? 0) > 3500,
  );
  client.mock.mockImplementation(async () => {
    throw Error('connection closed');
  });
  await assert.rejects(
    api.send('lost', thread, message),
    (e) => e instanceof ProviderError && !(e instanceof CapacityHeld),
  );
  assert.equal(client.mock.calls.length, 4);
  assert.equal(await enforcementActive(), false);
});

test('Unipile throttle immediately blocks other routes for that account, including reminders', async (t) => {
  const fixture = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { type: 'api/too_many_requests' },
      { status: 429, headers: { ...rate(0), 'Retry-After': '100' } },
    ),
  );
  await assert.rejects(api.typing(bot, thread), ProviderError);
  const held = (e: unknown) => e instanceof CapacityHeld && (e.retryAfter ?? 0) > 90;
  const otherClient = new Instagram('private-key');
  await assert.rejects(otherClient.chats(bot), held);
  await assert.rejects(otherClient.pinMessage(bot, thread, message, true), held);
  await assert.rejects(withReminderCapacity(send), held);
  assert.equal(fixture.mock.calls.length, 1);
  assert.equal(await enforcementActive(), false);
  fixture.mock.mockImplementation(async () => sent());
  await otherClient.send('other-account', thread, message);
  await db().query("UPDATE bot_history_limits SET retry_at=now()-interval '1 second'");
  await send();
  assert.equal(fixture.mock.calls.length, 3);
});

test('typing, pinning, attachments and directory requests cannot escape local quotas', async (t) => {
  const fixture = t.mock.method(globalThis, 'fetch', async () => sent());
  for (const endpoint of ['typing', 'pin', 'attachment', 'chats'] as const) {
    await db().query(
      `INSERT INTO bot_provider_calls(route,account_key,status,completed_at)
       SELECT $1,$2,200,now() FROM generate_series(1,50)`,
      [providerRoutes[endpoint], mac('provider-quota', bot)],
    );
  }
  await assert.rejects(api.chats(bot), CapacityHeld);
  await assert.rejects(api.typing(bot, thread), CapacityHeld);
  await assert.rejects(api.pinMessage(bot, thread, message, true), CapacityHeld);
  await api
    .voiceText(bot, {
      id: message,
      chatId: thread,
      senderId: 'user',
      self: false,
      text: '',
      at: new Date().toISOString(),
      voice: { id: 'audio' },
    })
    .catch((error: unknown) => assert(error instanceof CapacityHeld));
  assert.equal((await summary('attachment')).held, 1);
  assert.equal(fixture.mock.calls.length, 0);
});

test('active Meta DMs restrict Unipile history and actions to approved groups and preserve discovery', async (t) => {
  await db().query(`UPDATE organizer SET meta_dm_key='active';
    INSERT INTO threads(id,name,is_group,selected,bot_approved)
    VALUES ('dm','Direct',false,true,true),('unapproved','Other',true,true,false)`);
  const group = { id: thread, name: 'crew', type: 'group', is_readonly: false };
  const replies = [
    Response.json({ data: [group] }),
    Response.json(group),
    Response.json({ data: [] }),
    sent(),
  ];
  const fixture = t.mock.method(globalThis, 'fetch', async () => replies.shift()!);
  assert.equal((await api.chats(bot)).items[0].id, thread);
  assert((await api.chat(bot, thread)).group);
  await api.messages(bot, thread);
  await send();
  for (const id of ['dm', 'unapproved', 'unknown', 'meta:opaque']) {
    await assert.rejects(api.messages(bot, id), ProviderError);
    await assert.rejects(api.reactions(bot, id, message), ProviderError);
    await assert.rejects(api.typing(bot, id), ProviderError);
    await assert.rejects(api.pinMessage(bot, id, message, true), ProviderError);
    await assert.rejects(api.send(bot, id, message), ProviderError);
  }
  await assert.rejects(api.chat(bot, 'meta:opaque'), ProviderError);
  await assert.rejects(api.send('wrong-account', thread, message), ProviderError);
  await db().query('UPDATE threads SET muted=true WHERE id=$1', [thread]);
  await assert.rejects(withReminderCapacity(send), ProviderError);
  assert.equal(fixture.mock.calls.length, 4);
});

test('the optional group cap serializes approval races and unmute without revoking existing groups', async (t) => {
  const original = process.env;
  process.env = {
    ...original,
    HUGO_UNIPILE_GROUP_LIMIT: '2',
    APP_ORIGIN: 'https://example.invalid',
    PILOT_INVITE: randomBytes(32).toString('hex'),
    UNIPILE_API_KEY: 'fixture',
    UNIPILE_WEBHOOK_SECRET: 'fixture',
  };
  t.after(() => {
    process.env = original;
  });
  await db().query("UPDATE organizer SET meta_dm_key='active'");
  const fixture = t.mock.method(globalThis, 'fetch', async (input: string | URL) =>
    Response.json({
      id: new URL(input).pathname.split('/').at(-1),
      type: 'group',
      name: 'new group',
      is_readonly: false,
    }),
  );
  const approve = (chatId: string) => control({ action: 'select', chatId, consent: true }, 'session', api);
  const race = await Promise.allSettled([approve('one'), approve('two')]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(race.filter((r) => r.status === 'rejected' && r.reason.status === 409).length, 1);
  assert.equal(fixture.mock.calls.length, 1);
  await control({ action: 'mute', chatId: thread }, 'session', api);
  await approve('three');
  await assert.rejects(control({ action: 'unmute', chatId: thread }, 'session', api), { status: 409 });
  process.env.HUGO_UNIPILE_GROUP_LIMIT = '0';
  await assert.rejects(approve('four'), { status: 409 });
  process.env.HUGO_UNIPILE_GROUP_LIMIT = 'typo';
  await assert.rejects(approve('five'), { status: 503 });
  assert.equal(
    (await db().query('SELECT 1 FROM threads WHERE is_group AND NOT muted AND bot_approved')).rowCount,
    2,
  );
  assert.equal(fixture.mock.calls.length, 2);
});
