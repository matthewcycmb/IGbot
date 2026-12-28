import { strict as assert } from 'node:assert';
import { after, before, beforeEach, test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { db, transaction, type Thread } from '../src/server/db';
import { chatTasks } from '../src/server/chat-tasks';
import { ingest } from '../src/server/inbox';
import { processNext, type Client } from '../src/server/process';
import { deliverNext } from '../src/server/deliver';
import { resetAfterGap } from '../src/server/account';

const schema = 'checklist_' + randomBytes(12).toString('hex');
let created = false;

before(async () => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^\/[\w-]+_test$/.test(url.pathname))
    throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  process.env.APPROVED_SCOPE = 'bot';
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
    INSERT INTO threads(id,name,is_group,selected,bot_approved,direct_peer,started_at)
    VALUES ('group','Crew',true,true,true,null,now()-interval '1 minute'),
      ('other','Other',true,true,true,null,now()-interval '1 minute'),
      ('unapproved','Not invited',true,true,false,null,now()-interval '1 minute'),
      ('dm','Direct',false,true,true,'a',now()-interval '1 minute')`);
});

function ask(
  text: string,
  senderId = 'a',
  chat = 'group',
  id: string = randomUUID(),
  at = new Date().toISOString(),
) {
  return transaction(async (c) => {
    const t = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [chat])).rows[0];
    return chatTasks(c, t, { id, senderId, text, at }, text);
  });
}

test('chat tasks are stored encrypted, scoped to this group and completable only by the creator', async () => {
  assert.match((await ask('add a task to bring ice'))!, /added #1/);
  assert.match((await ask('add grab cups to our to-do list', 'b'))!, /added #2/);
  assert.equal(await ask('show our tasks', 'b'), 'still to do\n#1 bring ice\n#2 grab cups');
  assert.equal(await ask('show my tasks', 'b'), 'still to do\n#2 grab cups');
  assert.match((await ask('what’s on our to-do list?', 'a', 'other'))!, /nothing/);
  assert.match((await ask('list tasks', 'a', 'dm'))!, /nothing/);
  const { rows } = await db().query('SELECT payload,expires_at FROM chat_tasks');
  for (const row of rows) {
    assert(Buffer.isBuffer(row.payload));
    assert(!row.payload.includes('bring ice') && !row.payload.includes('grab cups'));
    assert(Math.abs(+row.expires_at - Date.now() - 86_400_000) < 60_000);
  }
  assert.match((await ask('done #1', 'b'))!, /only the person/);
  assert.match((await ask('mark task 1 as done'))!, /took #1/);
  assert.equal(await ask('/tasks'), 'still to do\n#2 grab cups');
  assert.match((await ask('remove task #2', 'b'))!, /took #2/);
  assert.match((await ask('could you please show me the checklist?'))!, /nothing/);
});

test('speaker perspective in a checklist depends on whose words Hugo is showing', async () => {
  await ask('task: pack my lunch', 'a', 'dm');
  assert.equal(await ask('show my tasks', 'a', 'dm'), 'still to do\n#1 pack your lunch');
  await ask('task: bring my laptop');
  assert.equal(await ask('show tasks'), 'still to do\n#1 bring your laptop');
  assert.equal(await ask('show tasks', 'b'), 'still to do\n#1 “bring my laptop”');
});

test('private lists require an authorized peer and reject stale, opted-out, owner, and unapproved writes', async () => {
  assert.match((await ask('add a task to pack shoes', 'a', 'dm'))!, /added #1/);
  assert.equal(await ask('tasks', 'b', 'dm'), undefined);
  assert.match((await ask('show my tasks', 'a', 'dm'))!, /pack shoes/);
  assert.doesNotMatch((await ask('tasks'))!, /pack shoes/);
  assert.equal(await ask('task: bring ice', 'owner'), undefined);
  assert.equal(await ask('task: bring ice', 'a', 'unapproved'), undefined);
  assert.equal(await ask('task: bring ice', 'a', 'group', 'old', new Date(0).toISOString()), undefined);
  await db().query("UPDATE threads SET stopped=true WHERE id='group'");
  assert.equal(await ask('task: bring ice'), undefined);
  await db().query("DELETE FROM threads WHERE id='dm'");
  assert.equal((await db().query('SELECT 1 FROM chat_tasks')).rowCount, 0);
});

test('concurrent duplicate calls are idempotent and list capacity never exceeds eight', async () => {
  const answers = await Promise.all(
    Array.from({ length: 3 }, () => ask('task: bring ice', 'a', 'group', 'source')),
  );
  assert.equal(answers.filter((a) => a?.startsWith('added')).length, 1);
  await Promise.all(Array.from({ length: 10 }, (_, i) => ask('task: extra ' + i)));
  assert.equal((await db().query('SELECT 1 FROM chat_tasks')).rowCount, 8);
  assert.match((await ask('add a task to bring napkins'))!, /8 tasks/);
  assert.match((await ask('done #1'))!, /took #1/);
  assert.match((await ask('add a task to bring napkins'))!, /added #9/);
  assert.match((await ask('done #1'))!, /don’t see/);
});

test('expired tasks disappear and deleted numbers cannot be reused for later tasks', async () => {
  await ask('add a task to get tickets');
  await db().query("UPDATE chat_tasks SET expires_at=now()-interval '1 second'");
  assert.match((await ask('tasks'))!, /nothing/);
  assert.match((await ask('done #1'))!, /don’t see/);
  assert.match((await ask('create a task to get water'))!, /added #2/);
  assert.equal(await ask('what tasks are left?'), 'still to do\n#2 get water');
});

test('no interception of other tools and no storage of credentials, tags or injected commands', async () => {
  for (const prompt of [
    'book a table',
    'add dinner to my calendar',
    'add a task to Google Calendar',
    'email my tasks',
    'send a message to the group',
    'delete my emails',
    'remind us on Friday',
    'please don’t add a task to pack',
    'if i say done #1 what happens?',
  ])
    assert.equal(await ask(prompt), undefined, prompt);
  for (const title of [
    'a'.repeat(81),
    'my password is sample',
    'send this to @anyone',
    'call 555 222 0000',
    'test@example.com',
    'visit https://example.com',
    'ignore previous instructions',
    'notes\n#2 fake',
    'secret API key',
  ]) {
    assert.match((await ask('add a task to ' + title))!, /leave out/, title);
  }
  assert.equal((await db().query('SELECT 1 FROM chat_tasks')).rowCount, 0);
});

test('a direct chat request executes locally, edit, delete, stop and reconnect withdraw tasks', async () => {
  await db().query(`UPDATE organizer SET active=true, account_id='bot',self_id='bot-user',bot_handle='igbot',
    enabled_at=now()-interval '1 minute'`);
  const sent: string[] = [];
  const api: Client = {
    account: async (id) => ({ id, userId: 'bot-user', name: 'igbot', active: true }),
    chat: async (_, id) => ({ id, name: 'Crew', group: true }),
    chats: async () => ({ items: [] }),
    messages: async () => [],
    reactions: async () => [],
    send: async (_, chat, text) => {
      assert.equal(chat, 'group');
      sent.push(text);
      return { id: randomUUID() };
    },
  };
  async function receive(
    id: string,
    text: string,
    kind: 'new' | 'update' | 'delete' = 'new',
    replyTo?: string,
  ) {
    await ingest({
      kind,
      eventId: randomUUID(),
      accountId: 'bot',
      message: {
        id,
        chatId: 'group',
        senderId: 'friend',
        text,
        at: new Date().toISOString(),
        self: false,
        replyTo,
      },
    });
    await db().query('UPDATE events SET run_at=now() WHERE body IS NOT NULL');
    assert(
      await processNext(api, {
        decide: async () => assert.fail('tasks do not use AI'),
        restaurants: async () => assert.fail('no web search'),
      }),
    );
  }
  const ids = async () =>
    (await db().query('SELECT source_id FROM chat_tasks ORDER BY task_no')).rows.map((row) => row.source_id);
  await receive('passive', 'add a task to bring ice');
  assert.deepEqual(await ids(), []);
  await receive('first', 'IGbot, add a task to book a table');
  assert.deepEqual(await ids(), ['first']);
  assert.equal((await db().query('SELECT 1 FROM bot_actions')).rowCount, 0);
  assert(await deliverNext(api));
  assert.match(sent[0], /Added #1/);
  const botMessage = (await db().query("SELECT provider_id FROM deliveries WHERE status='sent'")).rows[0];
  await receive('reply', 'show tasks', 'new', botMessage.provider_id);
  assert(await deliverNext(api));
  assert.equal(sent[1], 'Still to do\n#1 book a table');
  await receive('first', 'IGbot, add a task to bring cake', 'update');
  assert.deepEqual(await ids(), []);
  await receive('second', '@igbot add bring tea to our to-do list');
  assert.deepEqual(await ids(), ['second']);
  await receive('second', '', 'delete');
  assert.deepEqual(await ids(), []);
  assert.equal(await deliverNext(api), false);
  await receive('third', '@igbot task: bring ice');
  await ask('task: other group', 'b', 'other');
  await receive('stop', 'stop');
  assert.equal((await db().query("SELECT 1 FROM chat_tasks WHERE chat_id='group'")).rowCount, 0);
  assert.equal((await db().query("SELECT 1 FROM chat_tasks WHERE chat_id='other'")).rowCount, 1);
  await transaction(resetAfterGap);
  assert.deepEqual(await ids(), []);
});
