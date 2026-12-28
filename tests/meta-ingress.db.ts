import assert from 'node:assert/strict';
import { randomBytes, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import { POST } from '../src/app/api/meta/route';
import { mac, open } from '../src/server/config';
import { db, owner } from '../src/server/db';
import { webhookKey } from '../src/server/inbox';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import { ingestSignedMeta } from '../src/server/meta-ingress';

const schema = 'meta_ingress_' + randomBytes(10).toString('hex');
const account = '17841400000000001',
  secret = randomBytes(32).toString('hex');
let created = false;
const chat = (from: number) => metaChatId(account, String(from));
function item(from: number, text = 'hugo', mid = 'm-' + from, timestamp = Date.now()) {
  return { sender: { id: String(from) }, recipient: { id: account }, timestamp, message: { mid, text } };
}
async function send(...messaging: unknown[]) {
  const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, messaging }] });
  const result = await POST(
    new Request('https://bot.example/api/meta', {
      method: 'POST',
      body,
      headers: {
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
      },
    }),
  );
  return result.status;
}

describe('signed Meta webhook bursts', () => {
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
      PILOT_INVITE: randomBytes(32).toString('hex'),
      APP_ORIGIN: 'https://bot.example',
      APPROVED_SCOPE: 'bot',
      IGBOT_DIRECT_MESSAGES: '1',
      BOT_HANDLE: 'hugothedog.co',
      META_IG_ACCOUNT_ID: account,
      META_IG_APP_ID: '120001',
      META_IG_ACCESS_TOKEN: randomBytes(32).toString('hex'),
      META_APP_SECRET: secret,
      META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
      META_DM_MODE: 'active',
    };
    assert.deepEqual(
      (await db().query("SELECT current_database() AS name,current_setting('search_path') AS path")).rows[0],
      { name: url.pathname.slice(1), path: schema },
    );
    await db().query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
    await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    try {
      if (created) await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await db().end();
    }
  });
  beforeEach(async () => {
    await db().query(`TRUNCATE threads,events CASCADE;
    UPDATE organizer SET active=true,paused=false,account_id='a',self_id='b',bot_handle='hugothedog.co',
    bot_direct_since=now()-interval '30 seconds',enabled_at=now()-interval '30 seconds',meta_dm_since=now()-interval '10 seconds'`);
    await db().query('UPDATE organizer SET meta_dm_key=$1', [metaBinding(await owner())]);
  });
  test('simultaneous new private DMs commit in bounded batches with the right recipient and encrypted payload', async () => {
    const count = 268;
    const requests = Array.from({ length: count }, (_, i) => item(i + 1, 'hi ' + (i + 1)));
    const results = await Promise.all(requests.map((m) => send(m)));
    assert.deepEqual([...new Set(results)], [200]);
    const { rows } = await db()
      .query(`SELECT t.id,t.direct_peer,t.meta_recipient,e.body,e.received_at,w.inbound_at,e.occurred_at
      FROM threads t JOIN events e ON t.id=e.chat_id JOIN bot_meta_windows w ON t.id=w.chat_id`);
    assert.equal(rows.length, count);
    assert(new Set(rows.map((r) => +r.received_at)).size <= 4);
    for (const r of rows) {
      const sender = open<string>(r.id, r.meta_recipient);
      assert.equal(r.id, chat(+sender));
      assert.equal(r.direct_peer, mac('participant', JSON.stringify([r.id, sender])));
      assert.equal(+r.occurred_at, +r.inbound_at);
      assert.deepEqual(open<{ message: unknown }>(r.id, r.body).message, {
        chatId: r.id,
        senderId: sender,
        id: 'm-' + sender,
        self: false,
        text: 'hi ' + sender,
        at: r.occurred_at.toISOString(),
      });
    }
  });

  test('returning peers share a commit, keep their recipient, and cannot move the window backwards', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => i + 1);
    const time = Date.now() - 1000;
    const burst = async (label: string, ts: number) => {
      const statuses = await Promise.all(ids.map((n) => send(item(n, label, label + '-' + n, ts))));
      assert.deepEqual([...new Set(statuses)], [200]);
    };
    await burst('first', time);
    const recipients = async () =>
      (await db().query('SELECT id,meta_recipient FROM threads ORDER BY id')).rows;
    const initial = await recipients();
    await burst('next', time + 500);
    await burst('older', time - 500);
    assert.deepEqual(await recipients(), initial);
    const { rows } = await db().query('SELECT chat_id,body,xmin::text AS tx FROM events');
    assert.equal(rows.length, 3 * ids.length);
    assert.equal(new Set(rows.map((r) => r.tx)).size, 3);
    assert.equal(
      (await db().query('SELECT 1 FROM bot_meta_windows WHERE inbound_at=$1', [new Date(time + 500)]))
        .rowCount,
      ids.length,
    );
    for (const row of rows) {
      const { message } = open<{ message: { senderId: string } }>(row.chat_id, row.body);
      assert.equal(chat(+message.senderId), row.chat_id);
    }
  });
  test('retries, repeated peers, edits, stops, and stale timestamps cannot bypass the ordinary path', async () => {
    const first = item(1, 'hi', 'first', Date.now() - 1000);
    assert.equal(await send(first), 200);
    const earlier = (await db().query('SELECT inbound_at FROM bot_meta_windows')).rows[0].inbound_at;
    const edit = {
      sender: { id: '2' },
      recipient: { id: account },
      timestamp: Date.now(),
      message_edit: { mid: 'second', text: 'changed', num_edit: 1 },
    };
    const results = await Promise.all([
      send({ ...first, timestamp: Date.now() }),
      send(item(2, 'hello', 'second')),
      send(edit),
      send(item(3, 'stop')),
      send(item(4)),
      send(item(5)),
      send(item(6, 'old', 'old', Date.now() - 20000)),
      send(item(7, 'first', 'a'), item(7, 'next', 'b')),
    ]);
    assert.deepEqual([...new Set(results)], [200]);
    assert.equal((await db().query('SELECT id FROM threads')).rowCount, 6);
    const { rows } = await db().query('SELECT chat_id,body,stop_candidate FROM events ORDER BY received_at');
    assert.equal(rows.length, 8);
    assert.deepEqual(
      rows.filter((r) => r.chat_id === chat(2)).map((r) => open<{ kind: string }>(r.chat_id, r.body).kind),
      ['new', 'update'],
    );
    assert.equal(rows.find((r) => r.chat_id === chat(3)).stop_candidate, chat(3));
    assert.equal(
      +(await db().query('SELECT inbound_at FROM bot_meta_windows WHERE chat_id=$1', [chat(1)])).rows[0]
        .inbound_at,
      +earlier,
    );
    assert.equal(rows.filter((r) => r.chat_id === chat(6)).length, 0);
  });
  test('existing exclusions, mismatched peers, and replay marks survive a simultaneous burst', async () => {
    const ids = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12];
    await Promise.all(ids.map((n) => send(item(n))));
    await db().query('DELETE FROM events');
    await db().query('UPDATE threads SET muted=true WHERE id=$1', [chat(1)]);
    await db().query('UPDATE threads SET stopped=true WHERE id=$1', [chat(2)]);
    await db().query("UPDATE threads SET direct_peer='someone-else' WHERE id=$1", [chat(3)]);
    await db().query("INSERT INTO message_marks(chat_id,message_id,digest) VALUES ($1,'m-4',$2)", [
      chat(4),
      mac('content', 'hugo'),
    ]);
    await db().query("UPDATE threads SET started_at=now()+interval '1 day' WHERE id=$1", [chat(5)]);
    await db().query('UPDATE threads SET bot_approved=false WHERE id=$1', [chat(8)]);
    await db().query('UPDATE threads SET selected=false WHERE id=$1', [chat(9)]);
    await db().query('UPDATE threads SET meta_recipient=NULL WHERE id=$1', [chat(10)]);
    await db().query('UPDATE threads SET is_group=true WHERE id=$1', [chat(11)]);
    await db().query('INSERT INTO chat_routes(chat_id,webhook_key,verified) VALUES ($1,$2,true)', [
      chat(11),
      webhookKey('a', chat(12)),
    ]);
    const results = await Promise.all([...ids, 6, 7].map((n) => send(item(n))));
    assert.deepEqual([...new Set(results)], [200]);
    assert.deepEqual(
      new Set((await db().query('SELECT chat_id FROM events')).rows.map((r) => r.chat_id)),
      new Set([chat(6), chat(7)]),
    );
  });
  test('paused opt-outs persist and a mismatched binding never activates a new thread', async () => {
    await send(item(1));
    await db().query('UPDATE organizer SET paused=true');
    await Promise.all([send(item(1, 'stop', 'bye')), send(item(2)), send(item(3))]);
    assert.equal((await db().query('SELECT id FROM threads WHERE stopped AND muted')).rowCount, 1);
    await db().query("UPDATE organizer SET paused=false,meta_dm_key='wrong-binding'");
    await Promise.all([send(item(4)), send(item(5))]);
    assert.equal((await db().query('SELECT id FROM threads')).rowCount, 1);
  });
  test('one cloud activation check per batch, with no cached authorization between batches', async () => {
    const pool = db();
    const environment = process.env;
    let acquired = 0;
    const onAcquire = () => {
      acquired++;
    };
    // Use the already connected local fixture pool. Exercise the cloud guard
    // below the Next route so no post-response provider workers are started.
    const run = () =>
      Promise.allSettled(
        Array.from({ length: 100 }, (_, i) =>
          ingestSignedMeta([
            {
              kind: 'new',
              eventId: 'cloud-' + i,
              accountId: account,
              senderId: String(i + 1),
              id: 'message-' + i,
              at: new Date().toISOString(),
              text: 'hi',
            },
          ]),
        ),
      );
    try {
      process.env = {
        ...environment,
        HUGO_CLOUD: '1',
        HUGO_ACCOUNT_ID: 'a',
        BOT_EXCLUDED_USER: 'other',
        OPENAI_API_KEY: 'fixture',
        UNIPILE_API_KEY: 'fixture',
        UNIPILE_WEBHOOK_SECRET: 'fixture',
      };
      await pool.query('UPDATE bot_cloud_control SET enabled=true');
      pool.on('acquire', onAcquire);
      assert((await run()).every((r) => r.status === 'fulfilled' && r.value));
      assert.equal(acquired, 2);
      await pool.query('UPDATE bot_cloud_control SET enabled=false');
      acquired = 0;
      assert((await run()).every((r) => r.status === 'rejected'));
      assert.equal(acquired, 1);
    } finally {
      pool.off('acquire', onAcquire);
      process.env = environment;
    }
  });
  test('a failed commit returns 503 for every affected request and redelivery succeeds', async () => {
    await db().query(`CREATE FUNCTION deny_commit() RETURNS trigger AS $$ BEGIN
      RAISE EXCEPTION 'fixture failure'; END; $$ LANGUAGE plpgsql;
      CREATE CONSTRAINT TRIGGER deny_commit AFTER INSERT ON events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION deny_commit()`);
    const requests = [item(1), item(2)];
    assert.deepEqual(await Promise.all(requests.map((m) => send(m))), [503, 503]);
    assert.equal((await db().query('SELECT id FROM threads')).rowCount, 0);
    await db().query('DROP TRIGGER deny_commit ON events');
    assert.deepEqual(await Promise.all(requests.map((m) => send(m))), [200, 200]);
    assert.equal((await db().query('SELECT chat_id FROM bot_meta_windows')).rowCount, 2);
  });
});
