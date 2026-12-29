// Simulated authorized DMs and groups, real PostgreSQL transactions, no external calls.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { BotAI, BotDecision } from '../src/server/bot-ai';
import { mac, open } from '../src/server/config';
import { controlDb, db, owner } from '../src/server/db';
import { ingest } from '../src/server/inbox';
import { metaBinding } from '../src/server/meta-config';
import { ingestMeta } from '../src/server/meta-routing';
import { processNext, type Client } from '../src/server/process';
import { draftAssistant } from '../src/server/group-bot';
import { botActivity } from '../src/server/hugo-monitor';
import { pendingFor } from '../src/server/reconcile';
import { reminderCalendar } from '../src/server/reminder-calendar';
import {
  claimWorkers,
  leaseMs,
  refreshWorker,
  releaseWorker,
  startWorkerHeartbeat,
} from '../src/server/worker-leases';

const schema = 'meta_ai_' + randomBytes(10).toString('hex');
const account = '17841400000000001',
  secret = randomBytes(32).toString('hex');
let created = false;
const api = new Proxy({} as Client, {
  get() {
    assert.fail('No Unipile access');
  },
});
const model: BotAI = {
  async decide() {
    return { kind: 'answer', text: 'fresh answer' };
  },
  async restaurants() {
    return 'nearby places';
  },
};
function send(
  sender = 1,
  id = 'first',
  text = 'how do we play charades?',
  kind: 'new' | 'edit' | 'delete' = 'new',
) {
  return ingestMeta([
    {
      accountId: account,
      senderId: String(sender),
      at: new Date().toISOString(),
      id,
      eventId: 'event-' + kind + '-' + sender + '-' + id,
      text,
      kind,
    },
  ]);
}
async function replies() {
  const { rows } = await db().query(
    "SELECT chat_id,reply_body FROM deliveries WHERE kind='reply' AND status='pending'",
  );
  return rows.map((r) => open<{ text: string }>(r.chat_id, r.reply_body).text);
}
function blocked(client: Client = api, decision?: BotDecision) {
  const begun = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const work = processNext(client, {
    ...model,
    async decide() {
      begun.resolve();
      await resume.promise;
      return decision ?? { kind: 'answer', text: 'stale answer' };
    },
  });
  return {
    work,
    started: Promise.race([
      begun.promise,
      work.then(() => {
        throw Error('expected model call');
      }),
    ]),
    release: resume.resolve,
  };
}
async function groupMessage(id: string, text: string, kind: 'new' | 'update' = 'new') {
  await ingest({
    eventId: 'group-' + kind + '-' + id,
    accountId: 'a',
    kind,
    message: { id, text, at: new Date().toISOString(), chatId: 'group', senderId: 'friend', self: false },
  });
}
async function groupSetup() {
  await db().query(`INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced)
  VALUES ('group','Dinner',true,true,true,now()-interval '1 minute',true)`);
  await groupMessage('game', 'Hugo, how do we play charades?');
}
async function unresolvedStop() {
  await db().query(`INSERT INTO events(id,account_id,chat_id,occurred_at,run_at,body,stop_candidate)
    VALUES ('possible-stop','a','unknown-route',now(),now(),decode('01','hex'),'')`);
}
describe('fenced chat model turns', { timeout: 30000 }, () => {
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
      META_TYPING_ENABLED: '0',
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
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  beforeEach(async () => {
    await db().query(`TRUNCATE threads,events,bot_request_budget,bot_meta_invalid,bot_latency CASCADE;
    UPDATE organizer SET active=true,paused=false,unipile_offline=false,interrupted=false,account_id='a',self_id='b',bot_handle='hugothedog.co',
    bot_direct_since=now()-interval '30 seconds',enabled_at=now()-interval '30 seconds',meta_dm_since=now()-interval '10 seconds'`);
    await db().query('UPDATE organizer SET meta_dm_key=$1,meta_checked_at=now(),meta_credential=$2', [
      metaBinding(await owner()),
      mac('meta-credential', process.env.META_IG_ACCESS_TOKEN!),
    ]);
  });
  test('copied browser takeover and payment links never reach the model or request history', async () => {
    const token = 'private'.repeat(8);
    for (const page of ['checkout', 'assist']) {
      for (const path of ['/' + page + '#', '%2F' + page + '%23']) {
        assert(await send(1, 'link-' + path, 'Explain https://bot.example' + path + token));
        assert(
          await processNext(api, {
            ...model,
            async decide() {
              return assert.fail('Link sent to model');
            },
          }),
        );
      }
    }
    assert.deepEqual(await replies(), []);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE history IS NOT NULL')).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 0);
  });
  test('a private question about acting on my behalf describes enabled tools without executing one', async (t) => {
    const env = process.env;
    process.env = { ...env, OPENAI_API_KEY: 'fixture', HUGO_WEB_ENABLED: '1', HUGO_BIG_WAY_STORES: '5065' };
    t.after(() => {
      process.env = env;
    });
    let calls = 0;
    await send(1, 'capabilities', 'u can do stuff on behalf right');
    assert(
      await processNext(api, {
        ...model,
        async decide() {
          calls++;
          return { kind: 'answer', text: 'I can’t take actions on your behalf.' };
        },
      }),
    );
    assert.equal(calls, 0);
    const answers = await replies();
    assert.equal(answers.length, 1);
    assert.match(answers[0], /reminders.*supported sites.*waitlist.*\?$/i);
    for (const table of ['bot_actions', 'bot_web_budget', 'chat_tasks'])
      assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
  });
  test('private booking capabilities answer without opening a checkout or calling a model', async (t) => {
    const env = process.env;
    process.env = {
      ...env,
      HUGO_WEB_ENABLED: '1',
      HUGO_WEB_AGENT: '1',
      HUGO_CONCIERGE: '1',
      HUGO_BIG_WAY_STORES: '5065',
    };
    t.after(() => {
      process.env = env;
    });
    const questions = ['only waitlists?', 'what can you actually book?', 'what can you submit?'];
    for (const [index, question] of questions.entries()) {
      assert(await send(index + 1, 'capability-' + index, question));
      assert(
        await processNext(api, {
          ...model,
          async decide() {
            return assert.fail('Capability question sent to model');
          },
        }),
      );
    }
    const answers = await replies();
    assert.equal(answers.length, questions.length);
    for (const answer of answers) assert.match(answer, /Cal\.com.*Big Way waitlist/i);
    for (const table of ['bot_actions', 'bot_web_budget', 'chat_tasks', 'bot_booking_attempts'])
      assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
  });
  test('a possible stop holds an unrelated group request until the route hold expires', async () => {
    await groupSetup();
    await unresolvedStop();
    const client = {} as Client;
    assert.equal(await processNext(client, model), false);
    assert.equal(
      (await db().query("SELECT 1 FROM events WHERE chat_id='group' AND body IS NOT NULL")).rowCount,
      1,
    );
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 0);
    await db().query("UPDATE events SET received_at=now()-interval '16 seconds' WHERE id='possible-stop'");
    assert(await processNext(client, model));
    assert.deepEqual(await replies(), ['fresh answer']);
  });
  test('a possible stop arriving during inference holds delivery without repeating or losing the model turn', async () => {
    await groupSetup();
    const gate = blocked({} as Client);
    try {
      await gate.started;
      await unresolvedStop();
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
    assert.equal((await db().query(pendingFor('$1'), ['group'])).rowCount, 1);
    await db().query("DELETE FROM events WHERE id='possible-stop'");
    assert.equal((await db().query(pendingFor('$1'), ['group'])).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
  });
  test('a verified Meta STOP is still binding if the channel expires before pickup', async () => {
    await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    assert(await send(1, 'halt', 'stop'));
    await db().query("UPDATE organizer SET meta_checked_at=now()-interval '3 hours'");
    assert(await processNext(api, model));
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped AND muted')).rowCount, 1);
    assert.deepEqual(await replies(), []);
  });
  test('a Meta calendar link remains available during a Unipile outage and is revoked by cancellation', async () => {
    await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    assert(await send(1, 'reminder', 'remind me in 48 hours to study and add it to my calendar'));
    assert(await processNext(api, model));
    const token = (await replies())[0].split('/reminder#')[1];
    assert(token);
    assert(await reminderCalendar(token));
    await db().query('UPDATE organizer SET paused=true');
    assert.equal(await reminderCalendar(token), undefined);
    await db().query('UPDATE organizer SET paused=false');
    assert(await send(1, 'cancel', 'cancel reminder'));
    assert.equal(await reminderCalendar(token), undefined);
    assert(await processNext(api, model));
    assert.equal(await reminderCalendar(token), undefined);
  });
  test('group answers preserve queue order, release both pools and cancel superseded nudges', async () => {
    await groupSetup();
    await db().query(
      "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at) VALUES ('group','prior',1,'nudge',now())",
    );
    const client = {} as Client;
    const gate = blocked(client);
    try {
      await gate.started;
      assert.equal(db().totalCount, db().idleCount);
      assert.equal(controlDb().totalCount, controlDb().idleCount);
      await groupMessage('more', 'Hugo, what about teams?');
      assert.equal(await processNext(client, model), false);
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
    assert.equal(
      (await db().query("SELECT status FROM deliveries WHERE kind='nudge'")).rows[0].status,
      'cancelled',
    );
    const histories: string[][] = [];
    await processNext(client, {
      ...model,
      async decide(input) {
        histories.push(input.history.map((m) => m.id));
        return { kind: 'answer', text: 'yes' };
      },
    });
    assert.deepEqual(histories, [['game', 'more']]);
  });
  for (const change of ['stop', 'edit', 'new plan', 'unchanged']) {
    test('only a current approved group turn can create a heart prompt after ' + change, async () => {
      await groupSetup();
      const gate = blocked({} as Client, {
        kind: 'plan',
        title: 'Game night',
        location: null,
        localStart: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10) + 'T20:00',
        proposer: 0,
        leadMinutes: null,
      });
      try {
        await gate.started;
        if (change === 'stop') await groupMessage('stop', 'stop');
        if (change === 'edit') await groupMessage('game', 'new topic', 'update');
        if (change === 'new plan') await db().query(`UPDATE threads SET plans='[{"id":"replacement"}]'`);
      } finally {
        gate.release();
        await gate.work;
      }
      const plans = (await db().query('SELECT plans FROM threads')).rows[0].plans;
      if (change === 'unchanged') {
        assert.equal(plans.length, 1);
        assert.equal(plans[0].status, 'confirming');
        assert.deepEqual(plans[0].evidence, ['game']);
        assert.deepEqual(plans[0].participants, [mac('participant', JSON.stringify(['group', 'friend']))]);
      } else assert.deepEqual(plans, change === 'new plan' ? [{ id: 'replacement' }] : []);
      assert.equal(
        (await db().query("SELECT 1 FROM deliveries WHERE status='pending' AND kind='confirm'")).rowCount,
        change === 'unchanged' ? 1 : 0,
      );
    });
  }
  test('more than six concurrent model calls can wait and still leave every DB client available', async () => {
    const count = 9;
    for (let i = 1; i <= count; i++) assert(await send(i));
    const gates = Array.from({ length: count }, () => blocked());
    try {
      await Promise.all(gates.map((g) => g.started));
      for (const pool of [db(), controlDb()]) {
        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);
      }
      assert.equal(
        (await db().query('SELECT 1 FROM events WHERE ai_claim IS NOT NULL AND body IS NOT NULL')).rowCount,
        count,
      );
      assert.equal((await db().query('SELECT 1 FROM message_marks')).rowCount, 0);
      assert(await send(1, 'follow', 'what about teams?'));
      assert.equal(await processNext(api, model), false);
    } finally {
      gates.forEach((g) => g.release());
      await Promise.all(gates.map((g) => g.work));
    }
    const seen: string[][] = [];
    assert(
      await processNext(api, {
        ...model,
        async decide(input) {
          seen.push(input.history.map((m) => m.id));
          return { kind: 'answer', text: 'teams work' };
        },
      }),
    );
    assert.deepEqual(seen, [['first', 'follow']]);
    assert.equal((await replies()).length, count + 1);
  });
  test('restaurant search also waits without retaining a SQL transaction', async () => {
    await send();
    const idle: boolean[] = [];
    await processNext(api, {
      async decide() {
        return { kind: 'restaurant', area: 'here', query: 'lunch' };
      },
      async restaurants() {
        idle.push(db().idleCount === db().totalCount && controlDb().idleCount === controlDb().totalCount);
        return 'lunch nearby';
      },
    });
    assert.deepEqual(idle, [true]);
    assert.deepEqual(await replies(), ['lunch nearby']);
  });
  test('a lost AI transaction recovers on the real clock while a healthy slow call keeps both leases', async (t) => {
    assert(leaseMs <= 8000);
    await send(1, 'abandoned');
    const started = performance.now();
    const [abandoned] = await claimWorkers(1);
    await db().query(`CREATE FUNCTION interrupt_turn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'worker lost'; END $$;
      CREATE TRIGGER interrupt_turn BEFORE UPDATE ON events FOR EACH ROW
      WHEN (OLD.ai_claim IS NOT NULL AND NEW.body IS NULL) EXECUTE FUNCTION interrupt_turn()`);
    try {
      await assert.rejects(processNext(api, model), /worker lost/);
    } finally {
      await db().query('DROP TRIGGER interrupt_turn ON events; DROP FUNCTION interrupt_turn()');
    }
    assert.equal(
      (await db().query('SELECT 1 FROM events WHERE ai_claim IS NOT NULL AND run_at>clock_timestamp()'))
        .rowCount,
      1,
    );
    await send(2, 'healthy');
    const [healthy] = await claimWorkers(1);
    const heartbeat = startWorkerHeartbeat(healthy);
    const slow = blocked(api, { kind: 'answer', text: 'slow answer' });
    try {
      await slow.started;
      assert.equal(await processNext(api, model), false);
      // No clock skips or forced SQL expiry. Outlive the nominal lease.
      await wait(leaseMs + 250);
      assert.equal(await refreshWorker(abandoned), false);
      assert(await heartbeat.keep());
      assert.equal(
        (await db().query('SELECT 1 FROM bot_worker_leases WHERE expires_at>clock_timestamp()')).rowCount,
        1,
      );
      const [replacement] = await claimWorkers(1);
      try {
        assert.equal(replacement.slot, abandoned.slot);
        assert.notEqual(replacement.claim, abandoned.claim);
        await releaseWorker(abandoned);
        assert(await refreshWorker(replacement));
        assert(await processNext(api, model));
        assert.deepEqual(await replies(), ['fresh answer']);
        t.diagnostic(
          'Elapsed through recovered reply preparation: ' + Math.round(performance.now() - started) + ' ms',
        );
        assert.equal(await processNext(api, model), false);
      } finally {
        await releaseWorker(replacement);
      }
    } finally {
      slow.release();
      await slow.work;
      await heartbeat.stop();
      await releaseWorker(healthy);
    }
    assert.deepEqual((await replies()).sort(), ['fresh answer', 'slow answer']);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 2);
    assert.equal(
      (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR ai_claim IS NOT NULL')).rowCount,
      0,
    );
  });
  test('an expired worker cannot overwrite a replacement or consume a second admission', async () => {
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await db().query('UPDATE events SET run_at=clock_timestamp()');
      assert(await processNext(api, model));
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['fresh answer']);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
    assert.equal((await db().query('SELECT 1 FROM message_marks')).rowCount, 1);
  });
  test('expired private questions stay visible after draining, without counting replays or opt-outs', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    assert(await send());
    const gate = blocked();
    try {
      await gate.started;
      assert(await send(2));
      assert(await send(3, 'halt', 'stop'));
      t.mock.timers.tick(301_000);
    } finally {
      gate.release();
      await gate.work;
    }
    assert(await processNext(api, model));
    assert(await processNext(api, model));
    assert.equal(await send(2), false);
    assert.equal(await processNext(api, model), false);
    assert.deepEqual(await replies(), []);
    assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
    assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped')).rowCount, 1);
    assert.equal((await db().query('SELECT 1 FROM bot_request_budget')).rowCount, 1);
    const state = await botActivity();
    assert.deepEqual(state.expiredLastHour, { beforeProcessing: 1, duringInference: 1 });
    assert(state.alerts.includes('inbox_expired'));
    assert(state.alerts.includes('inference_expired'));
    assert.doesNotMatch(JSON.stringify(state), /charades|event-new|meta:/);
    assert.deepEqual((await db().query('SELECT stage,duration_ms FROM bot_latency ORDER BY stage')).rows, [
      { stage: 'inbox_expired', duration_ms: 301_000 },
      { stage: 'inference_expired', duration_ms: 301_000 },
    ]);
  });
  test('a missing optional latency table cannot strand old questions', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await send();
    t.mock.timers.tick(301_000);
    await db().query('ALTER TABLE bot_latency RENAME TO offline_latency');
    try {
      assert(await processNext(api, model));
      assert.equal(
        (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR retries>0')).rowCount,
        0,
      );
      assert.deepEqual(await replies(), []);
      assert.equal((await botActivity()).expiredLastHour, undefined);
    } finally {
      await db().query('ALTER TABLE offline_latency RENAME TO bot_latency');
    }
  });
  test('a withdrawal during inference still wins when the answer is also late', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await send(1, 'first', '', 'delete');
      t.mock.timers.tick(301_000);
    } finally {
      gate.release();
      await gate.work;
    }
    assert(await processNext(api, model));
    assert.deepEqual(await replies(), []);
    assert.deepEqual((await botActivity()).expiredLastHour, { beforeProcessing: 0, duringInference: 0 });
  });
  for (const reason of [
    'queued stop',
    'processed stop',
    'unsend',
    'edit',
    'pause',
    'ineligible',
    'stale window',
    'credential revoked',
    'changed context',
  ]) {
    test('drops an in-flight answer after ' + reason, async () => {
      await send();
      const gate = blocked();
      try {
        await gate.started;
        if (reason === 'queued stop' || reason === 'processed stop') {
          await send(1, 'stop', 'stop');
          if (reason === 'processed stop') {
            assert(await processNext(api, model));
            assert.equal((await db().query('SELECT 1 FROM threads WHERE stopped')).rowCount, 1);
          }
        } else if (reason === 'edit') await send(1, 'first', 'updated', 'edit');
        else if (reason === 'unsend') await send(1, 'first', '', 'delete');
        else if (reason === 'pause') await db().query('UPDATE organizer SET paused=true');
        else if (reason === 'ineligible') await db().query('UPDATE threads SET selected=false');
        else if (reason === 'stale window')
          await db().query("UPDATE bot_meta_windows SET inbound_at=now()-interval '1 day'");
        else if (reason === 'credential revoked')
          await db().query('INSERT INTO bot_meta_invalid(credential) SELECT meta_credential FROM organizer');
        else await db().query('UPDATE threads SET changed_at=now()');
      } finally {
        gate.release();
        await gate.work;
      }
      assert.deepEqual(await replies(), []);
      assert.equal((await db().query('SELECT 1 FROM threads WHERE history IS NOT NULL')).rowCount, 0);
    });
  }
  test('confirmed Unipile outage while inferring keeps independently authorized Meta DMs usable', async () => {
    await send();
    const gate = blocked();
    try {
      await gate.started;
      await db().query('UPDATE organizer SET active=false,interrupted=true,unipile_offline=true');
    } finally {
      gate.release();
      await gate.work;
    }
    assert.deepEqual(await replies(), ['stale answer']);
  });
  test('a missing private model answer gets one short reply and ignored group chatter stays silent', async () => {
    const input = {
      history: [],
      now: new Date().toISOString(),
      timeZone: 'UTC',
      handle: 'hugothedog.co',
      addressed: true,
      direct: true,
      metaDirect: true,
    };
    for (const decision of [null, { kind: 'ignore' }, { kind: 'answer', text: '   ' }, new Error('failed')]) {
      const ai = {
        ...model,
        async decide() {
          if (decision instanceof Error) throw decision;
          return decision as BotDecision;
        },
      };
      const text = await draftAssistant(input, [], ai);
      assert(text?.trim() && text.length < 100);
      assert.equal(
        await draftAssistant({ ...input, addressed: false, direct: false, metaDirect: false }, [], ai),
        undefined,
      );
    }
  });
});
