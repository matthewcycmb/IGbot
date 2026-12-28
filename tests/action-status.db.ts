import { strict as assert } from 'node:assert';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { db } from '../src/server/db';
import { historyRetryAt, historyUsage, Instagram } from '../src/server/instagram';
import { ProviderError } from '../src/provider';
import { checkPendingAction } from '../src/server/action-status';
import type { Unipile } from '../src/provider';
const schema = 'status_' + randomBytes(12).toString('hex');
let created = false;

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
    throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APPROVED_SCOPE = 'bot';
  process.env.PILOT_INVITE = randomBytes(32).toString('hex');
  process.env.UNIPILE_API_KEY = 'fake';
  process.env.UNIPILE_WEBHOOK_SECRET = 'fake';
  process.env.APP_ORIGIN = 'https://hugo.invalid';
  process.env.BOT_HANDLE = 'hugotest';
  process.env.IGBOT_DIRECT_MESSAGES = '1';
  process.env.APP_SECRET = randomBytes(32).toString('hex');
  const pool = db();
  const {
    rows: [check],
  } = await pool.query("SELECT current_database() AS name, current_setting('search_path') AS path");
  assert.equal(check.name, url.pathname.slice(1));
  assert.equal(check.path, schema);
  await pool.query('CREATE SCHEMA ' + schema);
  created = true;
  await pool.query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
});
after(async () => {
  if (!created) return;
  try {
    await db().query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally {
    await db().end();
  }
});

const id = randomUUID();
const fake: Pick<Unipile, 'account' | 'chat' | 'messages'> = {
  async account() {
    throw Error('no external calls');
  },
  async chat() {
    throw Error('no external calls');
  },
  async messages() {
    throw Error('no external calls');
  },
};
beforeEach(async () => {
  await db().query(`DELETE FROM threads;
 UPDATE organizer SET account_id='bot',active=true,paused=false,interrupted=false;
 INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at)
 VALUES('g','Test crew',true,true,true,now()-interval '1 minute');
 INSERT INTO message_marks(chat_id,message_id,digest) VALUES('g','source','digest')`);
  await db().query(
    `INSERT INTO bot_actions(id,chat_id,requester,sources,payload,state,status_due_at)
 VALUES($1,'g','actor',ARRAY['source'],'{}','pending',now()-interval '1 second')`,
    [id],
  );
});

test('history rate limits persist across clients, stay scoped to one account and expire', async (t) => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return requests === 1
      ? new Response(null, { status: 429, headers: { 'Retry-After': '70724' } })
      : Response.json({ data: [] });
  });
  const limited = (error: unknown) =>
    error instanceof ProviderError && error.status === 429 && !!error.retryAfter && error.retryAfter > 70715;
  await assert.rejects(new Instagram('mock').messages('bot', 'g'), limited);
  assert(await historyRetryAt('bot'));
  const dashboard = new Instagram('mock');
  await assert.rejects(dashboard.messages('bot', 'other'), limited);
  assert.equal(requests, 1);
  assert.deepEqual(await dashboard.messages('independent', 'g'), []);
  assert.equal(requests, 2);
  await db().query("UPDATE bot_history_limits SET retry_at=now()-interval '1 second'");
  assert.equal(await historyRetryAt('bot'), undefined);
  assert.deepEqual(await dashboard.messages('bot', 'g'), []);
  assert.equal(requests, 3);
});

test('the bot spends one read on a fresh client, filters at activation and records only current quota headers', async (t) => {
  const start = new Date('2026-12-27T16:00:00Z');
  const raw = {
    sender_id: 'person',
    is_sender: false,
    chat_id: 'g',
    text: 'hey',
    timestamp: start.toISOString(),
  };
  const page = {
    data: [
      { ...raw, id: 'before', timestamp: new Date(+start - 5).toISOString() },
      { ...raw, id: 'cutoff' },
      { ...raw, id: 'after', timestamp: new Date(+start + 1).toISOString() },
      { ...raw, id: 'wrong', chat_id: 'elsewhere', timestamp: new Date(+start + 1).toISOString() },
    ],
  };
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(new URL(url));
    return Response.json(page, {
      headers: {
        'X-RateLimit-Limit': '3000',
        'X-RateLimit-Remaining': ['2895', '3010', '25', '2893'][calls.length - 1],
        'X-RateLimit-Reset': '69825',
        'X-Cache': calls.length === 3 ? 'HIT' : 'MISS',
      },
    });
  });
  for (const [i, remaining] of [2895, 2895, 2895, 2893].entries()) {
    const messages = await new Instagram('mock').messages('profile', 'g', start);
    assert.deepEqual(
      messages.map((m) => m.id),
      ['after'],
    );
    assert.equal(calls.length, i + 1);
    assert.equal(calls[i].search, '?limit=20');
    const usage = await historyUsage('profile');
    assert.equal(usage?.allowance, 3000);
    assert.equal(usage?.remaining, remaining);
    assert.equal(await historyUsage('other'), undefined);
  }
  await db().query("UPDATE bot_history_usage SET reset_at=now()-interval '1 second'");
  assert.equal(await historyUsage('profile'), undefined);
});

test('only one poll claims a given interval, and a timeout cannot trigger a second submission', async () => {
  const operations: unknown[] = [];
  const check = () =>
    checkPendingAction(fake, async (data) => {
      operations.push(data);
      throw Error('timeout');
    });
  for (let i = 0; i < 5; i++) {
    const attempts = await Promise.all(Array.from({ length: 6 }, check));
    assert.equal(attempts.filter(Boolean).length, 1);
    assert.equal(await check(), false);
    assert.deepEqual(operations[i], { action: 'bot-action', op: 'check', id });
    const [{ status_checks, delay }] = (
      await db().query(
        'SELECT status_checks,round(extract(epoch FROM status_due_at-now()))::integer AS delay FROM bot_actions',
      )
    ).rows;
    assert.equal(status_checks, i + 1);
    if (i === 4) assert.equal(delay, null);
    else assert(Math.abs(delay - [30, 60, 120, 240][i]) < 3);
    await db().query("UPDATE bot_actions SET status_due_at=now()-interval '1 second'");
  }
  assert.equal(await check(), false);
  assert.equal(operations.length, 5);
});
test('no polling for a stopped, changed, private or unapproved conversation, or a different activation', async () => {
  const pause = async (block: string, unblock: string) => {
    await db().query(block);
    assert.equal(
      await checkPendingAction(fake, async () => {
        throw Error();
      }),
      false,
    );
    await db().query(unblock);
  };
  for (const [attr, value] of [
    ['selected', false],
    ['bot_approved', false],
    ['muted', true],
    ['stopped', true],
    ['is_group', false],
  ]) {
    await pause('UPDATE threads SET ' + attr + '=' + value, 'UPDATE threads SET ' + attr + '=' + !value);
  }
  await pause(
    "UPDATE threads SET started_at=now()+interval '1 second'",
    "UPDATE threads SET started_at=now()-interval '1 minute'",
  );
  await pause('UPDATE organizer SET paused=true', 'UPDATE organizer SET paused=false');
  await pause('UPDATE organizer SET interrupted=true', 'UPDATE organizer SET interrupted=false');
  await pause('UPDATE message_marks SET digest=null', "UPDATE message_marks SET digest='digest'");
  await pause(
    "UPDATE bot_actions SET sources=ARRAY['source','absent']",
    "UPDATE bot_actions SET sources=ARRAY['source']",
  );
  await pause('UPDATE bot_actions SET status_due_at=null', 'UPDATE bot_actions SET status_due_at=now()');
  for (const state of ['confirmed', 'failed', 'submitting', 'quoted', 'ready', 'draft']) {
    await pause("UPDATE bot_actions SET state='" + state + "'", "UPDATE bot_actions SET state='pending'");
  }
  assert.equal((await db().query('SELECT status_checks FROM bot_actions')).rows[0].status_checks, 0);
});
