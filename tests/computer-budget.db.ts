import { strict as assert } from 'node:assert';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { db, transaction, type Thread } from '../src/server/db';
import { computerReply } from '../src/server/computer-use';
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
    await db().end();
  }
});

beforeEach(async () => {
  await db().query(`DELETE FROM threads;
    DELETE FROM bot_web_budget;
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
test('web budget includes failures, spans chats and retires after an hour', async () => {
  process.env.HUGO_ISOLATED_DESKTOP = '1';
  assert.match((await ask())!, /Kitsilano/);
  assert.match((await ask('a', 'dm'))!, /Kitsilano/);
  assert.match((await ask('a', 'other', true))!, /couldn’t verify/);
  assert.match((await ask())!, /limit/);
  assert.deepEqual(options, [true, false, true]);
  const rows = (await db().query('SELECT actor_key,chat_key FROM bot_web_budget')).rows;
  assert.equal(new Set(rows.map((r) => r.actor_key)).size, 1);
  assert.equal(new Set(rows.map((r) => r.chat_key)).size, 3);
  assert.ok(rows.every((r) => r.actor_key.length === 43 && r.chat_key.length === 43));
  await db().query("UPDATE bot_web_budget SET at=now()-interval '61 minutes'");
  process.env.HUGO_ISOLATED_DESKTOP = '0';
  assert.match((await ask())!, /Kitsilano/);
  assert.equal(options.at(-1), false);
});
test('web budget enforced per group and across all participants', async () => {
  for (let i = 0; i < 8; i++) assert.match((await ask('user' + i))!, /Kitsilano/);
  assert.match((await ask('another'))!, /limit/);
  await db().query(
    "INSERT INTO bot_web_budget(actor_key,chat_key) SELECT 'external','external' FROM generate_series(1,12)",
  );
  assert.match((await ask('new', 'other'))!, /limit/);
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
