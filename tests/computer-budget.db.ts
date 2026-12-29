import { strict as assert } from 'node:assert';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { controlDb, db, transaction, type Thread } from '../src/server/db';
import { computerReply, reserveBrowserJobs } from '../src/server/computer-use';
import { beginTable, tableIdentity } from '../src/server/booking-limits';
const schema = 'web_' + randomBytes(12).toString('hex');
let created = false;

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
    throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APPROVED_SCOPE = 'bot';
  process.env.HUGO_WEB_ENABLED = '1';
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
    await Promise.all([db().end(), controlDb().end()]);
  }
});

beforeEach(async () => {
  delete process.env.HUGO_WEB_HOURLY_LIMIT;
  options.length = 0;
  await db().query(`DELETE FROM threads;
    DELETE FROM bot_web_budget;
    DELETE FROM bot_booking_attempts;
    INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at)
    VALUES ('group','Crew',true,true,true,null,now()-interval '1 minute'),
      ('other','Other',true,true,true,null,now()-interval '1 minute'),
      ('unapproved','Not invited',true,true,false,null,now()-interval '1 minute'),
      ('dm','Direct',false,true,true,'a',now()-interval '1 minute')`);
});

const text = 'use the computer to open nuba.ca and find the Kitsilano menu';
const options: boolean[] = [];
async function ask(senderId = 'a', chat = 'group', fail = false, query = text) {
  return transaction(async (c) => {
    const thread = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [chat])).rows[0];
    return computerReply(
      c,
      thread,
      { id: randomUUID(), senderId, text: query, at: new Date().toISOString() },
      query,
      senderId,
      async (task, opts) => {
        options.push(!!opts?.native);
        if (fail) throw Error();
        assert.equal(task.host, 'www.nuba.ca');
        return { href: 'https://www.nuba.ca/kitsilano', steps: 1, label: 'Kitsilano' };
      },
    );
  });
}
test('sandbox and payment jobs cannot exhaust the restaurant allowance', async () => {
  await db().query(`INSERT INTO bot_booking_attempts(action_id,phase,actor_key,chat_key,source_key)
    SELECT gen_random_uuid(),'request','a','other',prefix||i
    FROM unnest(ARRAY['sandbox:', 'payment:', 'salon:']) prefix CROSS JOIN generate_series(1,12) i`);
  const request = () =>
    transaction((c) => beginTable(c, tableIdentity(randomUUID(), 'a', 'dm', randomUUID()), false));
  for (let i = 0; i < 5; i++) assert.equal(await request(), undefined);
  assert.match((await request())!, /Too many table requests/);
});
test('web budget includes failures, spans chats and retires after an hour', async () => {
  process.env.HUGO_ISOLATED_DESKTOP = '1';
  assert.match((await ask())!, /Kitsilano/);
  assert.match((await ask('a', 'dm'))!, /Kitsilano/);
  assert.match((await ask('a', 'other', true))!, /couldn’t verify/);
  assert.match((await ask('a', 'dm'))!, /Kitsilano/);
  assert.match((await ask('a', 'other'))!, /Kitsilano/);
  assert.match((await ask())!, /limit.*60 min/i);
  assert.deepEqual(options, [true, false, true, false, true]);
  const rows = (await db().query('SELECT actor_key,chat_key FROM bot_web_budget')).rows;
  assert.equal(new Set(rows.map((r) => r.actor_key)).size, 1);
  assert.equal(new Set(rows.map((r) => r.chat_key)).size, 3);
  assert.ok(rows.every((r) => r.actor_key.length === 43 && r.chat_key.length === 43));
  await db().query("UPDATE bot_web_budget SET at=now()-interval '61 minutes'");
  process.env.HUGO_ISOLATED_DESKTOP = '0';
  assert.match((await ask())!, /Kitsilano/);
  assert.equal(options.at(-1), false);
});
test('a group has room for two full five-job allowances but still shares the operator budget', async () => {
  for (let i = 0; i < 10; i++) assert.match((await ask('user' + (i % 2)))!, /Kitsilano/);
  assert.match((await ask('another'))!, /limit/);
  await db().query(
    "INSERT INTO bot_web_budget(actor_key,chat_key) SELECT 'external','external' FROM generate_series(1,10)",
  );
  assert.match((await ask('new', 'other'))!, /limit/);
});
test('retry estimates use the latest applicable rolling window, including after a budget reduction', async () => {
  for (let i = 0; i < 5; i++) await ask();
  await db().query("UPDATE bot_web_budget SET at=statement_timestamp()-interval '54 minutes 30 seconds'");
  assert.match((await ask())!, /limit.*6 min/i);
  // All six jobs have to expire before a new job fits the lower account budget.
  process.env.HUGO_WEB_HOURLY_LIMIT = '1';
  await db().query(`INSERT INTO bot_web_budget(actor_key,chat_key,at)
    VALUES ('external','external',statement_timestamp()-interval '12 minutes 30 seconds')`);
  assert.match((await ask())!, /limit.*48 min/i);
  await db().query("UPDATE bot_web_budget SET at=statement_timestamp()-interval '59 minutes 45 seconds'");
  assert.match((await ask())!, /limit.*1 min\b/i);
  assert.equal(options.length, 5);
});
test('invalid browser budgets refuse work instead of falling back to a paid default', async () => {
  for (const limit of ['', '0', '-2', '2.5', '1e3', '120 extra', ' 20', '10001', 'Infinity']) {
    process.env.HUGO_WEB_HOURLY_LIMIT = limit;
    assert.match((await ask())!, /limit/, JSON.stringify(limit));
  }
  assert.equal(options.length, 0);
  assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 0);
});
test('a larger trial budget allows unrelated work past 20 without overspending the last slot', async () => {
  process.env.HUGO_WEB_HOURLY_LIMIT = '120';
  await db().query(
    "INSERT INTO bot_web_budget(actor_key,chat_key) SELECT 'u'||i,'c'||i FROM generate_series(1,119) i",
  );
  const replies = await Promise.all(
    Array.from({ length: 12 }, (_, i) => ask('peer' + i, i % 2 ? 'group' : 'other')),
  );
  assert.equal(replies.filter((reply) => reply?.includes('Kitsilano')).length, 1);
  assert.equal(options.length, 1);
  assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 120);
});
test('parallel single- and multi-venue searches respect each person, each chat and the operator cap', async () => {
  process.env.HUGO_WEB_HOURLY_LIMIT = '120';
  const jobs = (actor: string, chat: string, count: number) => reserveBrowserJobs({ id: chat }, actor, count);
  const admitted = async (requests: Promise<number>[]) =>
    (await Promise.all(requests)).reduce((a, b) => a + b, 0);
  assert.equal(await admitted(Array.from({ length: 12 }, (_, i) => jobs('same', 'chat' + i, 2))), 5);
  assert.equal(
    await admitted(Array.from({ length: 15 }, (_, i) => jobs('user' + i, 'same', (i % 2) + 1))),
    10,
  );
  assert.equal(await admitted(Array.from({ length: 60 }, (_, i) => jobs('u' + i, 'c' + i, 2))), 105);
  assert.equal(await jobs('another', 'other', 1), 0);
  assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 120);
});
test('browser spending survives failed chat transactions and independent chats can still proceed', async () => {
  process.env.HUGO_WEB_HOURLY_LIMIT = '2';
  await assert.rejects(
    transaction(async () => {
      assert.equal(await reserveBrowserJobs({ id: 'group' }, 'a', 1), 1);
      assert.match((await ask('b', 'other'))!, /Kitsilano/);
      throw Error('simulated lost delivery');
    }),
    /simulated lost delivery/,
  );
  assert.match((await ask('c', 'other'))!, /limit/);
  assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 2);
});
test('no browser job on a muted group, impersonation, opt out or DM request for a new site', async () => {
  assert.equal(await ask('owner'), undefined);
  assert.equal(await ask('b', 'dm'), undefined);
  assert.equal(await ask('a', 'unapproved'), undefined);
  assert.match(
    (await ask('a', 'dm', false, 'open museumofvancouver.ca and find the hours'))!,
    /supported public sites/,
  );
  await db().query("UPDATE threads SET muted=true WHERE id='group'");
  assert.equal(await ask(), undefined);
  assert.equal((await db().query('SELECT 1 FROM bot_web_budget')).rowCount, 0);
});
