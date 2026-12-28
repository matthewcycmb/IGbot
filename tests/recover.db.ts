import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import { ProviderError, type Account } from '../src/provider';
import { clearData, db, owner, transaction } from '../src/server/db';
import { ingest } from '../src/server/inbox';
import { syncNext, type Client } from '../src/server/process';
import { recoverConnection } from '../src/server/recover';

const schema = 'recover_' + randomBytes(12).toString('hex');
let created = false;
const original: Account = { id: 'acc_1', userId: '100', name: 'Alex', active: true };
const signal = (kind: 'interrupted' | 'disconnected' | 'connected' | 'removed', accountId = original.id) =>
  ingest({ kind, accountId, eventId: randomBytes(8).toString('hex') });
const again = () => db().query("UPDATE organizer SET recovery_after=now()-interval '1 second'");

describe('temporary Instagram outage recovery with a simulated provider', () => {
  before(async () => {
    const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !/^\/[\w-]+_test$/.test(url.pathname)
    ) {
      throw new Error('Set TEST_DATABASE_URL to a dedicated database ending in _test');
    }
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    process.env.APP_SECRET = randomBytes(32).toString('hex');
    process.env.APPROVED_SCOPE = 'pilot';
    delete process.env.OPENAI_API_KEY;
    delete process.env.UNIPILE_API_KEY;
    const pool = db();
    const check = await pool.query(
      "SELECT current_database() AS name, current_setting('search_path') AS path",
    );
    assert.equal(check.rows[0].name, url.pathname.slice(1));
    assert.equal(check.rows[0].path, schema);
    await pool.query('CREATE SCHEMA ' + schema);
    created = true;
    assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
    await pool.query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  });
  after(async () => {
    if (created) {
      try {
        await db().query('DROP SCHEMA ' + schema + ' CASCADE');
      } finally {
        await db().end();
      }
    }
  });
  beforeEach(async () => {
    await transaction(async (c) => {
      await clearData(c);
      await c.query(`UPDATE organizer SET account_id='acc_1',self_id='100',active=true,timezone='UTC',
          enabled_at=now()-interval '1 hour';
        INSERT INTO threads(id,name,is_group,selected,muted,synced,plans,history,started_at) VALUES
          ('dm','Sam',false,true,false,true,'[{"id":"lunch"}]','old',now()-interval '1 hour'),
          ('muted','Zoe',false,false,true,true,'[]',NULL,now()-interval '1 hour');
        INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,status) VALUES
          ('dm','lunch',1,'remind',now(),'pending'),('dm','lunch',1,'locked',now(),'sending');
        INSERT INTO events(id,account_id,chat_id,occurred_at,body,run_at)
          VALUES ('old','acc_1','dm',now(),'old',now())`);
    });
  });

  test('rechecks selected chats privately without replaying pre-outage jobs', async () => {
    await signal('interrupted');
    await signal('connected');
    const before = await owner();
    assert(!before.active && before.interrupted);
    assert.equal((await db().query('SELECT history FROM threads WHERE selected')).rows[0].history, null);
    assert.equal((await db().query('SELECT body FROM events')).rows[0].body, null);
    const chats: string[] = [];
    const never = async () => assert.fail('unexpected provider operation');
    const api: Client = {
      account: async (id) => {
        assert.equal(id, original.id);
        return original;
      },
      chat: never,
      chats: never,
      send: never,
      reactions: never,
      messages: async (_, chatId) => {
        chats.push(chatId);
        return [
          {
            id: 'invite',
            chatId,
            senderId: '100',
            self: true,
            text: 'Lunch tomorrow at 3 pm?',
            at: new Date(Date.now() - 180000).toISOString(),
          },
          {
            id: 'reply',
            chatId,
            senderId: '101',
            self: false,
            text: 'Yes',
            at: new Date(Date.now() - 120000).toISOString(),
          },
        ];
      },
    };
    assert(await recoverConnection(api));
    const after = await owner();
    assert(after.active && !after.interrupted && !after.all_chats);
    assert(after.enabled_at! > before.enabled_at!);
    const rows = await db().query('SELECT id,selected,muted,synced,plans FROM threads ORDER BY id');
    assert.deepEqual(rows.rows, [
      { id: 'dm', selected: true, muted: false, synced: false, plans: [] },
      { id: 'muted', selected: false, muted: true, synced: false, plans: [] },
    ]);
    assert(await syncNext(api));
    assert.deepEqual(chats, ['dm']);
    assert.equal(
      (await db().query('SELECT plans FROM threads WHERE selected')).rows[0].plans[0]?.status,
      'suggested',
    );
    assert.equal((await db().query("SELECT 1 FROM deliveries WHERE status!='cancelled'")).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
  });

  test('workers share one cooldown, including across retries, failures and another interruption', async () => {
    let checks = 0;
    const api = {
      account: async () => {
        checks++;
        if (checks === 1) throw new ProviderError(503);
        return { ...original, active: checks > 2 };
      },
    };
    await signal('interrupted', 'acc_wrong');
    assert(!(await recoverConnection(api)));
    assert.equal(checks, 0);
    await signal('interrupted');
    const results = await Promise.all([recoverConnection(api), recoverConnection(api)]);
    assert.deepEqual(results, [false, false]);
    assert.equal(checks, 1);
    assert((await owner()).recovery_after!.getTime() - Date.now() > 55000);
    await again();
    assert(!(await recoverConnection(api)));
    assert((await owner()).interrupted);
    await again();
    assert(await recoverConnection(api));
    await signal('interrupted');
    await signal('connected');
    assert(!(await recoverConnection(api)));
    assert.equal(checks, 3);
  });

  test('respects longer provider retry delays', async () => {
    await signal('interrupted');
    assert(
      !(await recoverConnection({
        account: async () => {
          throw new ProviderError(429, 300);
        },
      })),
    );
    const org = await owner();
    assert(org.interrupted && !org.active);
    assert(org.recovery_after!.getTime() - Date.now() > 295000);
  });

  test('restoring a connection does not lift a user pause', async () => {
    await signal('interrupted');
    assert(
      await recoverConnection({
        account: async () => {
          await db().query('UPDATE organizer SET paused=true');
          return original;
        },
      }),
    );
    const org = await owner();
    assert(org.active && org.paused);
  });

  test('missing accounts, invalid identities and required authentication stop automatic recovery', async () => {
    for (const result of [
      { ...original, id: 'acc_wrong' },
      { ...original, userId: 'other' },
      { ...original, active: false, requiresAuth: true as const },
      new ProviderError(404),
    ]) {
      await db().query('UPDATE organizer SET active=true,recovery_after=NULL');
      await signal('interrupted');
      assert(
        !(await recoverConnection({
          account: async () => {
            if (result instanceof Error) throw result;
            return result;
          },
        })),
      );
      await signal('interrupted');
      await signal('connected');
      await again();
      assert(!(await recoverConnection({ account: async () => original })));
      const org = await owner();
      assert(!org.active && !org.interrupted);
    }
  });

  for (const kind of ['disconnected', 'removed', 'interrupted'] as const) {
    test('a newer ' + kind + ' signal wins over a pending account response', async () => {
      await signal('interrupted');
      assert(
        !(await recoverConnection({
          account: async () => {
            await signal(kind);
            return original;
          },
        })),
      );
      const org = await owner();
      assert(!org.active);
      assert.equal(org.interrupted, kind === 'interrupted');
      assert.equal(org.account_id, kind === 'removed' ? null : original.id);
    });
  }
});
