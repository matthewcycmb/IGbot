import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import { confirmationText, followUpText, type Plan } from '../src/planner';
import type { ProviderEvent, RemoteMessage, RemoteReaction } from '../src/provider';
import { ProviderError } from '../src/provider';
import { open } from '../src/server/config';
import { clearData, db, transaction, type Thread } from '../src/server/db';
import { deliverNext } from '../src/server/deliver';
import { ingest } from '../src/server/inbox';
import { discoverNext, processNext, syncNext, type Client } from '../src/server/process';
import { pendingFor } from '../src/server/reconcile';

// Run only under node:test in a separate process. Never use a developer's
// DATABASE_URL, provider credentials, public schema, or real Instagram data.
const schema = 'queue_' + randomBytes(12).toString('hex');
let created = false;
const accountId = 'acc_pilot';
const chatId = 'dm';
let api: Client;
let clock = 0;
const sent: { id: string; text: string; accountId: string; chatId: string }[] = [];
const weekday = (ahead: number) =>
  new Intl.DateTimeFormat('en', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(Date.now() + ahead * 86400_000);

function incoming(
  id: string,
  self: boolean,
  text: string,
  replyTo?: string,
): Extract<ProviderEvent, { kind: 'new' | 'update' | 'delete' }> {
  clock = Math.max(Date.now(), clock + 1);
  return {
    accountId,
    eventId: 'evt_' + id,
    kind: 'new',
    message: {
      id,
      self,
      senderId: self ? '100' : '101',
      text,
      at: new Date(clock).toISOString(),
      chatId,
      replyTo,
    },
  };
}

function reaction(
  id: string,
  self: boolean,
  prompt: string,
  value = '❤️',
  removed = false,
): Extract<ProviderEvent, { kind: 'reaction' }> {
  return { ...incoming(id, self, value, prompt), kind: 'reaction', removed };
}

const ownerHeart: RemoteReaction = { self: true, senderId: '100', value: '❤' };
const peerHeart: RemoteReaction = { self: false, senderId: '101', value: '❤️' };
const invitePattern =
  /^so just to confirm:\n\nlunch on \w+, \w+ \d+ at 3pm\?\n\n❤️ to confirm\n- matt's personal assistant$/;

async function thread() {
  return (await db().query<Thread>('SELECT * FROM threads WHERE id=$1', [chatId])).rows[0];
}

async function drain(...events: ProviderEvent[]) {
  for (const e of events) await ingest(e);
  await db().query('UPDATE events SET run_at=now() WHERE body IS NOT NULL');
  for (let i = 0; i <= events.length; i++) if (!(await processNext(api))) return;
  assert.fail('Queue did not drain');
}

async function agree(location = '') {
  const invite = incoming('m1', true, `Lunch ${weekday(4)} at 3 pm${location ? ' at ' + location : ''}?`);
  const answer = incoming('m2', false, 'Yeah I’m down');
  // Deliver out of order and simulate duplicate webhook delivery.
  await drain(answer, invite, answer, { ...answer, eventId: 'evt_replayed' });
  const plan = (await thread()).plans[0];
  assert.equal(plan?.status, 'confirming');
  assert.deepEqual(plan.yes, []);
  assert.equal((await db().query('SELECT * FROM events WHERE body IS NOT NULL')).rowCount, 0);
  assert.equal((await db().query("SELECT * FROM deliveries WHERE status='pending'")).rowCount, 1);
}

async function confirmWithHearts(location = '') {
  await agree(location);
  assert(await deliverNext(api));
  assert.equal(sent.length, 1);
  const prompt = sent[0];
  assert.equal(prompt.accountId, accountId);
  assert.equal(prompt.chatId, chatId);
  if (location) assert(prompt.text.includes('\nat ' + location + '?'));
  else assert.match(prompt.text, invitePattern);
  await drain(incoming(prompt.id, true, prompt.text), reaction('m3', true, prompt.id, '❤'));
  const afterOwner = await thread();
  assert.deepEqual(afterOwner.plans[0].yes, ['owner']);
  const history = open<{ id: string }[]>(chatId, afterOwner.history!);
  assert.deepEqual(
    history.map((m) => m.id),
    ['m1', 'm2'],
  );
  await drain(reaction('m4', false, prompt.id));
  const plan = (await thread()).plans[0];
  assert.equal(plan.status, 'confirmed');
  const reminders = await db().query("SELECT * FROM deliveries WHERE kind='remind' AND status='pending'");
  assert.equal(reminders.rowCount, 1);
  assert.equal(reminders.rows[0].due_at.toISOString(), plan.reminderAt);
  return plan;
}

async function expectReceipt(kind: 'locked' | 'rechecked') {
  const before = (await thread()).plans[0];
  const priorSends = sent.length;
  await Promise.all([deliverNext(api), deliverNext(api)]);
  assert.equal(sent.length, priorSends + 1, 'exactly one worker may send this receipt');
  const receipt = sent[priorSends];
  assert.equal(receipt.chatId, chatId);
  assert.equal(receipt.accountId, accountId);
  assert.match(receipt.text, kind === 'locked' ? /^locked in! lunch on / : /^all set! lunch on /);
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: before.timeZone,
  })
    .format(new Date(before.startsAt))
    .toLowerCase()
    .replace(':00', '')
    .replace(/\s/g, '');
  const place = before.location ? '\nat ' + before.location : '';
  assert(
    receipt.text.endsWith(' at ' + time + place + ".\n/cancel to call it off\n- matt's personal assistant"),
  );
  const deliveries = await db().query('SELECT provider_id FROM deliveries WHERE kind=$1 AND status=$2', [
    kind,
    'sent',
  ]);
  assert.deepEqual(deliveries.rows, [{ provider_id: receipt.id }]);
  const echo = incoming(receipt.id, true, receipt.text);
  await drain(echo, { ...echo, eventId: echo.eventId + '-replay' });
  const {
    plans: [plan],
    history,
  } = await thread();
  assert.equal(plan.receiptId, receipt.id);
  assert.equal(plan.status, before.status);
  assert.equal(plan.promptId, before.promptId, 'receipt must not replace the reaction target');
  assert.deepEqual(plan.yes, before.yes);
  assert.equal(plan.reminderAt, before.reminderAt);
  assert(!open<{ id: string }[]>(chatId, history!).some((m) => m.id === receipt.id));
  assert.equal(await deliverNext(api), false);
  return plan;
}

async function confirmed(location = '') {
  await confirmWithHearts(location);
  return expectReceipt('locked');
}

async function expectFollowUp(kind: NonNullable<Plan['followUp']>) {
  const before = (await thread()).plans[0];
  assert.equal(before.followUp, kind);
  const sentBefore = sent.length;
  await Promise.all([deliverNext(api), deliverNext(api)]);
  assert.equal(sent.length, sentBefore + 1);
  const outgoing = sent[sentBefore];
  assert.equal(outgoing.text, followUpText(before, 'Matt'));
  const echo = incoming(outgoing.id, true, outgoing.text);
  await drain(echo, { ...echo, eventId: 'replay-' + outgoing.id });
  const result = await thread();
  const plan = result.plans[0];
  assert.equal(plan.followUpId, outgoing.id);
  assert(plan.followUpAt);
  assert.equal(plan.promptId, undefined);
  assert.deepEqual(plan.yes, []);
  assert(!open<{ id: string }[]>(chatId, result.history!).some((m) => m.id === outgoing.id));
  assert.equal(await deliverNext(api), false);
  return outgoing;
}

describe('isolated PostgreSQL queue with a fake Instagram transport', () => {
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
    clock = 0;
    sent.length = 0;
    api = {
      account: async (id) => ({ id, name: 'Matt', userId: '100', active: true }),
      chat: async (_, id) => ({ id, name: 'Alex', group: false, peerId: '101' }),
      chats: async () => ({ items: [] }),
      messages: async () => [],
      reactions: async () => [],
      send: async (accountId, chatId, text) => {
        const id = 'out_' + sent.length;
        sent.push({ id, text, accountId, chatId });
        return { id };
      },
    };
    await transaction(async (c) => {
      await clearData(c);
      await c.query(
        `UPDATE organizer SET account_id=$1, self_id='100', account_name='Matt',
        active=true, timezone='UTC', prompt_style=1, organizer_name='Matt', enabled_at=now()-interval '1 minute'`,
        [accountId],
      );
      await c.query(
        `INSERT INTO threads(id,name,is_group,selected,started_at) VALUES
        ($1,'Alex',false,true,now()-interval '1 minute')`,
        [chatId],
      );
    });
  });

  test('pending checks handle direct events, mapped stops and recent unknown stops for both query forms', async () => {
    const held = async (expected: boolean) => {
      const direct = await db().query(pendingFor('$1') + ' LIMIT 1', [chatId]);
      const correlated = await db().query(
        `SELECT EXISTS (${pendingFor('d.chat_id')}) AS held FROM (SELECT $1::text AS chat_id) d`,
        [chatId],
      );
      assert.equal(direct.rowCount, expected ? 1 : 0);
      assert.equal(correlated.rows[0].held, expected);
    };
    await db().query(
      `INSERT INTO events(id,account_id,chat_id,occurred_at,run_at,body)
       VALUES ('event',$1,'other',now(),now(),'test')`,
      [accountId],
    );
    await held(false);
    await db().query("UPDATE events SET stop_candidate=''");
    await held(true);
    await db().query("UPDATE events SET received_at=now()-interval '16 seconds'");
    await held(false);
    await db().query('UPDATE events SET received_at=now()');
    await db().query("INSERT INTO chat_routes(chat_id,webhook_key,verified) VALUES($1,'key',true)", [chatId]);
    await held(false);
    await db().query('UPDATE events SET stop_candidate=$1', [chatId]);
    await held(true);
    await db().query('UPDATE events SET stop_candidate=NULL,chat_id=$1', [chatId]);
    await held(true);
    await db().query('UPDATE events SET body=NULL');
    await held(false);
  });

  test('two fresh hearts and one receipt per round, with the reminder preserved after locking', async () => {
    const original = await confirmed();
    api.reactions = async () => [ownerHeart, peerHeart];
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    await Promise.all([deliverNext(api), deliverNext(api)]);
    assert.equal(sent.length, 3);
    assert.equal(
      sent[2].text,
      "still good for lunch tomorrow at 3pm?\n\n❤️ to confirm\n- matt's personal assistant",
    );
    const plan = (await thread()).plans[0];
    assert.equal(plan.status, 'checking');
    assert.equal(plan.promptId, sent[2].id);
    assert.deepEqual(plan.yes, []);
    await drain(
      reaction('old', false, original.promptId!),
      incoming('m5', false, 'yes', sent[2].id),
      incoming('m6', true, '❤️', sent[2].id),
      reaction('wrong-value', true, sent[2].id, '✅'),
    );
    assert.deepEqual((await thread()).plans[0].yes, []);
    assert.equal((await thread()).plans[0].status, 'checking');
    await drain(reaction('m7', true, sent[2].id), reaction('m8', false, sent[2].id, '❤'));
    assert.equal((await thread()).plans[0].status, 'reconfirmed');
    await expectReceipt('rechecked');
    assert.equal(sent.length, 4);
  });

  test('delivery uses the selected prompt style and optional organizer name', async () => {
    await db().query("UPDATE organizer SET prompt_style=5,organizer_name=''");
    await agree();
    assert(await deliverNext(api));
    const plan = (await thread()).plans[0];
    assert.equal(sent[0].text, confirmationText(plan, '', 5));
    assert.notEqual(sent[0].text, confirmationText(plan, '', 1));
  });

  test('a venue added after the invitation requires a fresh pair of hearts', async () => {
    await drain(incoming('m1', true, `Lunch ${weekday(4)} at 3pm?`), incoming('m2', false, 'yea'));
    assert(await deliverNext(api));
    assert.match(sent[0].text, invitePattern);
    await drain(reaction('heart', true, sent[0].id), incoming('m3', true, 'where should we meet?'));
    assert.equal(await deliverNext(api), false);
    const venue = incoming('m4', false, 'at The Keg');
    await drain(venue, { ...venue, eventId: 'venue-replay' });
    assert(await deliverNext(api));
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /^so just to confirm:[\s\S]*3pm\nat The Keg\?/);
    const plan = (await thread()).plans[0];
    assert.equal(plan.location, 'The Keg');
    assert.equal(plan.promptId, sent[1].id);
    await drain(reaction('wrong-target', false, sent[0].id));
    assert.deepEqual((await thread()).plans[0].yes, []);
    await drain(reaction('owner', true, sent[1].id), reaction('peer', false, sent[1].id));
    await expectReceipt('locked');
  });

  test('a venue added before the invitation sends only the latest details', async () => {
    await agree();
    await drain(incoming('where', false, 'at The Keg'));
    assert(await deliverNext(api));
    assert.match(sent[0].text, /3pm\nat The Keg\?/);
    assert.equal(await deliverNext(api), false);
    assert.equal(
      (await db().query("SELECT 1 FROM deliveries WHERE kind='confirm' AND status='cancelled'")).rowCount,
      1,
    );
  });

  test('a natural cancellation pauses both pending sends and asks just once', async () => {
    const before = await confirmWithHearts();
    const request = incoming('nah', false, 'nah i actually have to cancel');
    await drain(request, { ...request, eventId: 'replay-nah' });
    assert.equal((await thread()).plans[0].status, 'deciding');
    assert.equal(
      (await db().query("SELECT 1 FROM deliveries WHERE status='cancelled' AND kind IN ('locked','remind')"))
        .rowCount,
      2,
    );
    const question = await expectFollowUp('choice');
    assert.match(question.text, /reschedule or just cancel\?/);
    await drain(
      incoming('same', true, 'nah I actually have to cancel'),
      reaction('old', false, before.promptId!),
      reaction('not-a-vote', true, question.id),
    );
    assert.equal(await deliverNext(api), false);
    assert.deepEqual((await thread()).plans[0].yes, []);
    await drain(incoming('decision', false, 'just cancel', question.id));
    assert.equal((await thread()).plans[0].status, 'cancelled');
    assert.match((await expectFollowUp('cancelled')).text, /lunch is cancelled/);
    assert.equal(sent.length, 3);
  });

  test('a direct reschedule asks for details and retires a superseded approval before it sends', async () => {
    const before = await confirmed('The Keg');
    await drain(incoming('reschedule', false, 'nah I actually have to reschedule'));
    const question = await expectFollowUp('details');
    assert.match(question.text, /day and time/);
    await drain(incoming('change', false, `can we move it to ${weekday(5)} 4pm?`, question.id));
    const first = (await thread()).plans[0];
    assert.equal(first.status, 'approving');
    await drain(incoming('venue', false, 'can we move it to Starbucks instead?'));
    const latest = (await thread()).plans[0];
    assert(latest.revision > first.revision);
    assert.equal(latest.withdrawnStart, before.startsAt);
    const approval = await expectFollowUp('approval');
    assert.match(approval.text, /4pm\nat Starbucks/);
    assert.equal(
      (
        await db().query("SELECT status FROM deliveries WHERE kind='followup' AND revision=$1", [
          first.revision,
        ])
      ).rows[0].status,
      'cancelled',
    );
    await drain(incoming('stale', true, 'ok', question.id));
    assert.equal(await deliverNext(api), false);
    await drain(incoming('accept', true, 'ok', approval.id));
    assert(await deliverNext(api));
    assert.match(sent.at(-1)!.text, /^so just to confirm:[\s\S]*4pm\nat Starbucks\?/);
    assert.equal(await deliverNext(api), false);
  });

  test('a late cancellation pauses the plan without a delayed follow-up or an activatable suggestion', async () => {
    await confirmed();
    const missed = incoming('missed', false, 'nah i actually have to cancel');
    await drain(incoming('later', true, 'thanks'));
    await drain(missed);
    await drain(incoming('reply', true, 'ok'));
    const plan = (await thread()).plans[0];
    assert.equal(plan.status, 'cancelled');
    assert.equal(plan.followUp, undefined);
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 2);
  });

  test('an adjacent organizer ok supersedes an unsent approval question', async () => {
    await confirmed();
    await drain(incoming('nah', false, 'nah i actually have to cancel'));
    const choice = await expectFollowUp('choice');
    await drain(incoming('reschedule', false, 'reschedule', choice.id));
    const details = await expectFollowUp('details');
    await drain(
      incoming('change', false, `can we move it to ${weekday(5)} 4pm?`, details.id),
      incoming('accept', true, 'ok'),
    );
    assert(await deliverNext(api));
    assert.match(sent.at(-1)!.text, /^so just to confirm:[\s\S]*4pm/);
    assert.equal(await deliverNext(api), false);
    assert.equal((await thread()).plans[0].status, 'confirming');
  });

  test('an out-of-order organizer ok cannot send a new invitation or reactivate an old one', async () => {
    await confirmed();
    await drain(incoming('change', false, `can we move it to ${weekday(5)} 4pm?`));
    const approval = await expectFollowUp('approval');
    const late = incoming('late', true, 'ok', approval.id);
    await drain(incoming('later', false, 'thanks'));
    await drain(late);
    const pending = (await thread()).plans[0];
    assert.equal(pending.status, 'approving');
    assert.equal(pending.followUpId, approval.id);
    assert.equal(await deliverNext(api), false);
  });

  test('a withdrawal on the check-in stops its pending receipt and requires a fresh heart', async () => {
    await confirmed();
    api.reactions = async () => [ownerHeart, peerHeart];
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    assert(await deliverNext(api));
    const target = sent[2].id;
    const vote = reaction('owner-vote', true, target);
    await drain(vote, reaction('peer-vote', false, target));
    assert.equal((await thread()).plans[0].status, 'reconfirmed');
    const removal = reaction('withdrawn', true, target, '❤', true);
    removal.message.at = vote.message.at;
    await drain(removal, { ...vote, eventId: 'same-time-replay' }, incoming('typed', true, 'yes', target));
    const pending = (await thread()).plans[0];
    assert.equal(pending.status, 'checking');
    assert.deepEqual(
      pending.yes,
      pending.participants.filter((id) => id !== 'owner'),
    );
    assert.equal(await deliverNext(api), false);
    await drain(reaction('restored', true, target));
    await expectReceipt('rechecked');
    assert.equal(sent.length, 4);
  });

  for (const alreadySent of [false, true]) {
    test(
      '/cancel ' + (alreadySent ? 'quoted on the receipt' : 'before the receipt') + ' stops pending sends',
      async () => {
        const plan = alreadySent ? await confirmed() : await confirmWithHearts();
        await drain(incoming('cancel', false, '/cancel', plan.receiptId));
        const {
          plans: [cancelled],
          muted,
        } = await thread();
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.reminderAt, null);
        assert.equal(muted, false);
        const jobs = await db().query(
          "SELECT kind,status FROM deliveries WHERE kind IN ('locked','remind') ORDER BY kind",
        );
        assert.deepEqual(jobs.rows, [
          { kind: 'locked', status: alreadySent ? 'sent' : 'cancelled' },
          { kind: 'remind', status: 'cancelled' },
        ]);
        await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
        await expectFollowUp('cancelled');
        assert.equal(sent.length, alreadySent ? 3 : 2);
      },
    );
  }

  test('only one heart from each participant on the current prompt confirms each round', async () => {
    await agree();
    await deliverNext(api);
    const prompt = sent[0].id;
    await drain(
      reaction('unrelated', true, 'm1'),
      reaction('other-value', false, prompt, '👍'),
      reaction('old-checkmark', true, prompt, '✅'),
      reaction('similar', false, prompt, '♥️'),
      reaction('combined', true, prompt, '❤️‍🔥'),
      incoming('owner-text', true, 'yes'),
      incoming('peer-text', false, 'yea', prompt),
      incoming('owner-heart-message', true, '❤'),
      incoming('peer-heart-message', false, '❤️', prompt),
    );
    assert.deepEqual((await thread()).plans[0].yes, []);
    const first = reaction('owner-vote', true, prompt);
    await drain(first, first, reaction('repeat', true, prompt));
    assert.deepEqual((await thread()).plans[0].yes, ['owner']);
    assert.equal(await deliverNext(api), false);
    const peer = reaction('peer-vote', false, prompt, '❤');
    peer.message.senderId = 'alternate-profile-id';
    await drain(peer);
    const locked = await expectReceipt('locked');
    assert.equal(locked.status, 'confirmed');
    assert.equal(locked.reactionYes?.length, 2);
    api.reactions = async () => [ownerHeart, peerHeart];
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    await deliverNext(api);
    assert.equal(sent.length, 3);
    const reminder = sent[2].id;
    await drain(reaction('old', true, prompt), reaction('on-receipt', false, sent[1].id));
    const reopened = (await thread()).plans[0];
    assert.equal(reopened.status, 'checking');
    assert.deepEqual(reopened.yes, []);
    await drain(reaction('fresh-peer', false, reminder), reaction('fresh-owner', true, reminder));
    assert.equal((await expectReceipt('rechecked')).status, 'reconfirmed');
    assert.equal(sent.length, 4);
  });

  test('a bystander reaction in a group cannot stand in for an invited participant', async () => {
    process.env.APPROVED_SCOPE = 'groups';
    try {
      await db().query('UPDATE threads SET is_group=true WHERE id=$1', [chatId]);
      api.chat = async (_, id) => ({ id, name: 'Group', group: true });
      await agree();
      await deliverNext(api);
      const prompt = sent[0].id;
      const bystander = reaction('bystander', false, prompt);
      bystander.message.senderId = 'bystander';
      await drain(bystander, reaction('owner', true, prompt));
      const pending = (await thread()).plans[0];
      assert.equal(pending.status, 'confirming');
      assert.deepEqual(pending.yes, ['owner']);
      assert.equal(await deliverNext(api), false);
      await drain(reaction('peer', false, prompt));
      assert.equal((await expectReceipt('locked')).status, 'confirmed');
    } finally {
      process.env.APPROVED_SCOPE = 'pilot';
    }
  });

  test('replacing a heart withdraws the vote and prevents a stale receipt, then allows re-confirmation', async () => {
    await agree();
    await deliverNext(api);
    const prompt = sent[0].id;
    const vote = reaction('peer', false, prompt);
    await drain(reaction('owner', true, prompt), vote);
    assert.equal((await thread()).plans[0].status, 'confirmed');
    await drain(reaction('replacement', false, prompt, '✅'));
    await drain({ ...vote, eventId: 'late-peer-replay' });
    const revised = (await thread()).plans[0];
    assert.equal(revised.status, 'confirming');
    assert.deepEqual(revised.yes, ['owner']);
    assert.deepEqual(revised.reactionYes, ['owner']);
    assert.equal((await db().query("SELECT * FROM deliveries WHERE status='pending'")).rowCount, 0);
    assert.equal(await deliverNext(api), false);
    await drain(reaction('peer-again', false, prompt));
    await expectReceipt('locked');
    assert.equal(sent.length, 2);
    await drain(reaction('peer-remove', false, prompt, '❤', true));
    assert.equal((await thread()).plans[0].status, 'confirming');
    await drain(reaction('peer-restored', false, prompt));
    assert.equal((await thread()).plans[0].status, 'confirmed');
    assert.equal(await deliverNext(api), false, 'a sent receipt is not repeated');
    assert.equal(
      (await db().query("SELECT * FROM deliveries WHERE kind='remind' AND status='pending'")).rowCount,
      1,
    );
  });

  test('a typed yes cannot preserve a withdrawn heart or authorize reminders', async () => {
    await agree();
    await deliverNext(api);
    const prompt = sent[0].id;
    await drain(reaction('owner', true, prompt), reaction('peer', false, prompt));
    await expectReceipt('locked');
    await drain(incoming('typed', false, 'Yes', prompt), reaction('remove', false, prompt, '❤️', true));
    const plan = (await thread()).plans[0];
    assert.equal(plan.status, 'confirming');
    assert.deepEqual(plan.yes, ['owner']);
    assert(!plan.evidence.includes('typed'));
    assert.deepEqual(plan.reactionYes, ['owner']);
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 2);
  });

  test('legacy confirmed plans keep typed votes until the first heart-only reminder', async () => {
    const legacy = await confirmed();
    delete legacy.reactionYes;
    delete legacy.reactionAt;
    legacy.evidence.push('legacy-owner-yes', 'legacy-peer-yes');
    await db().query('UPDATE threads SET plans=$1', [JSON.stringify([legacy])]);
    await drain(incoming('unrelated', true, 'ok'));
    assert.deepEqual((await thread()).plans[0], legacy);
    api.reactions = async () => {
      throw new Error('no reaction votes to verify');
    };
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    await deliverNext(api);
    assert.equal((await thread()).plans[0].status, 'checking');
    assert.equal(sent.length, 3);
    const target = sent[2].id;
    await drain(incoming('typed', false, 'yes', target), incoming('typed-owner', true, 'yes', target));
    assert.deepEqual((await thread()).plans[0].yes, []);
    await drain(reaction('new-owner', true, target), reaction('new-peer', false, target));
    await expectReceipt('rechecked');
  });

  test('missing heart in the pre-reminder snapshot withdraws the vote without a webhook', async () => {
    await agree();
    await deliverNext(api);
    const prompt = sent[0].id;
    await drain(reaction('owner', true, prompt), reaction('peer', false, prompt));
    await expectReceipt('locked');
    const snapshots: string[][] = [];
    api.reactions = async (account, chat, target) => {
      snapshots.push([account, chat, target]);
      return [ownerHeart, { ...peerHeart, value: '✅' }];
    };
    await db().query("UPDATE deliveries SET due_at=now() WHERE kind='remind'");
    await deliverNext(api);
    assert.deepEqual(snapshots, [[accountId, chatId, prompt]]);
    const revised = (await thread()).plans[0];
    assert.equal(revised.status, 'confirming');
    assert.deepEqual(revised.yes, ['owner']);
    assert.deepEqual(revised.reactionYes, ['owner']);
    assert.equal(
      (await db().query("SELECT status FROM deliveries WHERE kind='remind'")).rows[0].status,
      'cancelled',
    );
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 2);
  });

  test('a changed time cancels the old job and requires a new confirmation round', async () => {
    const original = await confirmed();
    await drain(incoming('change', false, `Can we do ${weekday(5)} at 4 pm instead?`));
    const proposed = (await thread()).plans[0];
    assert.equal(proposed.status, 'approving');
    assert.equal(proposed.withdrawnStart, original.startsAt);
    assert.equal(
      (await db().query("SELECT status FROM deliveries WHERE kind='remind'")).rows[0].status,
      'cancelled',
    );
    const approval = await expectFollowUp('approval');
    assert.match(approval.text, /4pm/);
    await drain(
      incoming('other', false, 'ok', approval.id),
      reaction('old-heart', true, original.promptId!),
      reaction('approval-heart', true, approval.id),
    );
    assert.equal(await deliverNext(api), false);
    assert.equal((await thread()).plans[0].status, 'approving');
    await drain(incoming('accept', true, 'ok', approval.id));
    const revised = (await thread()).plans[0];
    assert.equal(revised.id, original.id);
    assert(revised.revision > original.revision);
    assert.equal(revised.status, 'confirming');
    assert.deepEqual(revised.yes, []);
    await deliverNext(api);
    assert.equal(sent.length, 4);
    assert.match(sent[3].text, /^so just to confirm:[\s\S]*4pm/);
    await drain(reaction('owner-again', true, sent[3].id), reaction('peer-again', false, sent[3].id));
    assert.equal((await thread()).plans[0].status, 'confirmed');
    assert.equal((await thread()).plans[0].withdrawnStart, undefined);
    assert(await deliverNext(api));
    assert.match(sent[4].text, /^locked in! lunch[\s\S]*4pm/);
    assert.equal(await deliverNext(api), false);
  });

  test('stop prevents future sends, clears history and ignores later messages', async () => {
    await agree();
    await drain(incoming('stop', false, 'Stop reminders'));
    const stopped = await thread();
    assert(stopped.muted);
    assert.deepEqual(stopped.plans, []);
    assert.equal(stopped.history, null);
    await ingest(incoming('ignored', true, 'Lunch Sunday at 3?'));
    assert.equal((await db().query("SELECT * FROM events WHERE id='evt_ignored'")).rowCount, 0);
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 0);
  });

  test('pilot discards out-of-scope messages before storage and keeps history private', async () => {
    const other = incoming('outside', false, 'hi');
    await ingest({ ...other, accountId: 'acc_different' });
    await ingest({ ...other, message: { ...other.message, chatId: 'unrelated' } });
    assert.equal((await db().query('SELECT * FROM events')).rowCount, 0);
    const invite = incoming('old', true, `Lunch ${weekday(4)} at 3 pm?`).message;
    const reply = incoming('oldreply', false, 'Yes').message;
    invite.at = new Date(Date.now() - 180000).toISOString();
    reply.at = new Date(Date.now() - 120000).toISOString();
    api.messages = async () => [invite, reply];
    assert(await syncNext(api));
    const result = await thread();
    assert.equal(result.plans[0]?.status, 'suggested');
    assert(result.history && !result.history.includes(invite.text));
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 0);
  });

  test('first sync recovers a live exchange during activation and deduplicates subsequent webhooks', async () => {
    const invite = incoming('fresh-invite', true, `Lunch ${weekday(4)} at 3pm?`);
    const reply = incoming('fresh-answer', false, 'yea');
    api.messages = async () => [invite.message, reply.message];
    assert(await syncNext(api));
    assert(await processNext(api));
    assert(await processNext(api));
    await drain(invite, reply);
    assert.equal((await thread()).plans[0].status, 'confirming');
    assert(await deliverNext(api));
    assert.equal(await deliverNext(api), false);
    assert.equal(sent.length, 1);
  });

  test('ambiguous sends are never blindly retried', async () => {
    await agree();
    let attempts = 0;
    api.send = async () => {
      attempts++;
      throw Error('Response lost');
    };
    await deliverNext(api);
    await db().query("UPDATE deliveries SET due_at=now(),attempted_at=now()-interval '15 minutes'");
    await deliverNext(api);
    assert.equal(attempts, 1);
    const result = await db().query('SELECT status FROM deliveries');
    assert.equal(result.rows[0].status, 'unavailable');
  });

  for (const kind of ['update', 'delete'] as const) {
    test(
      kind + ' of a revised venue invalidates its pending approval and never sends an acknowledgement',
      async () => {
        await confirmed('The Keg');
        const venue = incoming('venue', false, 'how about Starbucks instead?');
        await drain(venue);
        assert.equal((await thread()).plans[0].status, 'approving');
        await drain({ ...incoming('venue', false, ''), kind, eventId: 'revised-venue' });
        await drain(incoming('late-ok', true, 'ok'));
        const plan = (await thread()).plans[0];
        assert.equal(plan.status, 'cancelled');
        assert.equal(plan.followUp, undefined);
        assert.equal(await deliverNext(api), false);
        assert.equal(sent.length, 2);
      },
    );

    test(kind + ' of a supporting message invalidates a scheduled reminder', async () => {
      await confirmed();
      const edit = incoming('m2', false, kind === 'update' ? 'Maybe' : '');
      await drain({ ...edit, kind, eventId: 'evt_altered' });
      assert.equal((await thread()).plans[0].status, 'cancelled');
      const rows = await db().query("SELECT status FROM deliveries WHERE kind='remind'");
      assert.equal(rows.rows[0].status, 'cancelled');
      assert.equal(sent.length, 2);
    });
  }

  test('cancellation arriving during remote verification blocks the queued send', async () => {
    await agree();
    const getChat = api.chat;
    api.chat = async (...args) => {
      await ingest(incoming('abort', false, 'cancel it'));
      return getChat(...args);
    };
    await deliverNext(api);
    await db().query('UPDATE events SET run_at=now() WHERE body IS NOT NULL');
    assert(await processNext(api));
    assert.equal((await thread()).plans[0].status, 'cancelled');
    assert.equal(sent.length, 0);
    api.chat = getChat;
    await expectFollowUp('cancelled');
    assert.equal(sent.length, 1);
  });

  test('an account identity change blocks a send to an otherwise eligible thread', async () => {
    await agree();
    api.account = async (id) => ({ id, name: 'Different', userId: 'someone-else', active: true });
    await deliverNext(api);
    assert.equal(sent.length, 0);
    assert.equal((await db().query('SELECT status FROM deliveries')).rows[0].status, 'unavailable');
  });
  test('a missed stop webhook discovered just before a send mutes the chat', async () => {
    await agree();
    const lost = incoming('lost', false, 'stop');
    api.messages = async () => [lost.message];
    await deliverNext(api);
    assert.equal(sent.length, 0);
    assert(await processNext(api));
    assert.equal((await thread()).muted, true);
    assert.equal(await deliverNext(api), false);
  });
  test('out-of-order deletion prevents replaying the original agreement', async () => {
    const invite = incoming('invite', true, `Lunch ${weekday(4)} at 3?`);
    const reply = incoming('yes', false, 'yes');
    await drain({ ...reply, eventId: 'removed', kind: 'delete' });
    await drain(invite, reply);
    assert.equal((await thread()).plans.length, 0);
    assert.equal(await deliverNext(api), false);
  });
  test('a late confirmation does not cause an immediate second prompt', async () => {
    await agree();
    await deliverNext(api);
    const p = (await thread()).plans[0];
    p.startsAt = new Date(Date.now() + 22 * 3600000).toISOString();
    p.reminderAt = new Date(Date.now() - 2 * 3600000).toISOString();
    await db().query('UPDATE threads SET plans=$1', [JSON.stringify([p])]);
    await drain(reaction('owner-vote', true, sent[0].id), reaction('friend-vote', false, sent[0].id));
    const updated = (await thread()).plans[0];
    assert.equal(updated.status, 'confirmed');
    assert.equal(updated.reminderAt, null);
    await expectReceipt('locked');
    assert.equal(sent.length, 2);
  });

  test('the selected group can prove a different webhook ID even when its author is also the selected friend', async () => {
    process.env.APPROVED_SCOPE = 'groups';
    try {
      await db().query(`INSERT INTO threads(id,name,is_group,selected,started_at)
        VALUES('room','Room',true,true,now()-interval '1 minute')`);
      const answer = incoming('room-message', false, 'Hi');
      answer.message.chatId = 'other-id';
      answer.message.senderId = chatId;
      const requests: string[] = [];
      api.messages = async (_, id) => {
        requests.push(id);
        return id === 'room' ? [{ ...answer.message, chatId: id }] : [];
      };
      await ingest(answer);
      assert(await discoverNext(api));
      assert.deepEqual(requests, [chatId, 'room']);
      assert.equal(
        (await db().query('SELECT chat_id FROM chat_routes WHERE verified')).rows[0].chat_id,
        'room',
      );
      assert(await processNext(api));
      assert.equal((await thread()).history, null);
    } finally {
      process.env.APPROVED_SCOPE = 'pilot';
    }
  });

  describe('live inbox without a history scan', () => {
    beforeEach(async () => {
      process.env.APPROVED_SCOPE = 'inbox';
      await db().query('DELETE FROM threads; UPDATE organizer SET all_chats=true');
    });
    after(() => {
      process.env.APPROVED_SCOPE = 'pilot';
    });

    async function settle(...events: ProviderEvent[]) {
      for (const event of events) await ingest(event);
      await db().query('UPDATE events SET run_at=now() WHERE body IS NOT NULL');
      for (let i = 0; i < 40; i++) if (!(await processNext(api))) return;
      assert.fail('Worker did not settle');
    }
    const alias = 'webhook-id';
    function notification(id: string, self: boolean, text: string) {
      const row = incoming(id, self, text);
      row.message.chatId = alias;
      return row;
    }

    test('no background sync or history suggestions, even with a stale cursor and selected chats', async () => {
      await db().query(`INSERT INTO sync_cursor(singleton) VALUES(true);
        INSERT INTO threads(id,name,is_group,selected) VALUES('old','Old',false,true)`);
      const calls: string[] = [];
      api.chats = async () => {
        calls.push('list');
        return { items: [] };
      };
      api.messages = async () => {
        calls.push('history');
        return [];
      };
      const stale = incoming('old-time', false, 'Yes');
      stale.message.at = new Date(Date.now() - 86400000).toISOString();
      await ingest(stale);
      await ingest(reaction('random', false, 'nonexistent'));
      assert.equal(await syncNext(api), false);
      assert.equal(await discoverNext(api), false);
      assert.equal(await processNext(api), false);
      assert.deepEqual(calls, []);
      assert.equal((await db().query('SELECT 1 FROM events')).rowCount, 0);
    });

    test('enabling inbox cannot pair an older selected-chat invitation with a new reply', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,started_at)
        VALUES($1,'Alex',false,true,now()-interval '1 hour')`,
        [chatId],
      );
      const invite = incoming('older', true, `Lunch ${weekday(4)} at 3pm?`);
      invite.message.at = new Date(Date.now() - 30000).toISOString();
      await settle(invite);
      assert((await thread()).history);
      await db().query("UPDATE organizer SET enabled_at=now()-interval '5 seconds'");
      await settle({ ...invite, eventId: 'old-replay' }, incoming('newer', false, 'yes'));
      const t = await thread();
      assert.deepEqual(t.plans, []);
      assert.deepEqual(
        open<{ id: string }[]>(chatId, t.history!).map((m) => m.id),
        ['newer'],
      );
      assert.equal((await db().query("SELECT 1 FROM events WHERE id='old-replay'")).rowCount, 0);
    });

    test('a stop can be the first event in a newly active chat, without reading any messages', async () => {
      let reads = 0;
      api.messages = async () => {
        reads++;
        return [];
      };
      await settle(incoming('first', false, 'Stop reminders'));
      const t = await thread();
      assert(t.stopped && t.muted);
      assert.equal(reads, 0);
      assert.equal(t.history, null);
    });

    test('a participant can opt out while a known conversation is turned off, without retaining text', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,muted,started_at)
         VALUES($1,'Friend',false,false,true,now()-interval '1 hour')`,
        [chatId],
      );
      await settle(incoming('ignored', false, 'Lunch tomorrow?'));
      assert(!(await thread()).stopped);
      await settle(incoming('end', false, 'stop'));
      assert((await thread()).stopped);
      assert.equal((await db().query('SELECT 1 FROM events')).rowCount, 0);
    });

    test('a dormant chat recovers only newer context on first activity after resume', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,started_at)
        VALUES($1,'Alex',false,true,now()-interval '1 hour')`,
        [chatId],
      );
      const invite = incoming('missed', true, `Lunch ${weekday(4)} at 3pm?`);
      const answer = incoming('live', false, 'yes');
      const start = (await db().query('SELECT enabled_at FROM organizer')).rows[0].enabled_at;
      let reads = 0;
      api.messages = async (_, id, after) => {
        reads++;
        assert.equal(id, chatId);
        assert.equal(after?.getTime(), start.getTime() - 1);
        return [
          { ...invite.message, id: 'before', at: new Date(start.getTime() - 1000).toISOString() },
          invite.message,
          answer.message,
        ];
      };
      assert.equal(await syncNext(api), false);
      assert.equal(reads, 0);
      await settle(answer);
      assert.equal(reads, 1);
      const t = await thread();
      assert(t.synced);
      assert.deepEqual(
        open<{ id: string }[]>(chatId, t.history!).map((m) => m.id),
        ['missed', 'live'],
      );
      assert.equal(t.plans[0].status, 'confirming');
    });

    test('a throttled first recovery preserves verified live messages and backs off', async () => {
      let reads = 0;
      api.messages = async () => {
        reads++;
        throw new ProviderError(429, 300);
      };
      await settle(incoming('one', true, 'Hello'), incoming('two', false, 'Hi'));
      assert.equal(reads, 1);
      const t = await thread();
      assert.deepEqual(
        open<{ id: string }[]>(chatId, t.history!).map((m) => m.id),
        ['one', 'two'],
      );
      assert.equal(t.sync_attempts, 1);
      assert.equal(
        (await db().query("SELECT 1 FROM threads WHERE sync_after>now()+interval '4 minutes'")).rowCount,
        1,
      );
    });

    test('a burst during alias verification rekeys every pending message in bounded batches', async () => {
      const burst = Array.from({ length: 35 }, (_, i) => notification('queued-' + i, false, 'hello'));
      api.chat = async () => ({ id: chatId, group: true, name: 'Friends' });
      api.messages = async () => [{ ...burst[0].message, chatId }];
      await settle(...burst);
      const t = await thread();
      assert.equal(open<{ id: string }[]>(chatId, t.history!).length, 20);
      assert.equal((await db().query('SELECT 1 FROM message_marks WHERE chat_id=$1', [chatId])).rowCount, 35);
      assert.equal(
        (await db().query('SELECT 1 FROM events WHERE body IS NOT NULL OR chat_id<>$1', [chatId])).rowCount,
        0,
      );
    });

    test('a stop during delivery survives delayed alias proof without blocking a different verified destination', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,started_at)
        VALUES($1,'Alex',false,true,now()-interval '1 minute')`,
        [chatId],
      );
      await agree();
      const stop = notification('urgent', false, 'stop');
      let injected = false;
      api.chat = async (_, id) => ({ id: id === alias ? chatId : id, group: false, name: 'Friend' });
      api.messages = async () => {
        if (!injected) {
          injected = true;
          await ingest(stop);
        }
        return [];
      };
      assert(await deliverNext(api));
      assert.equal(sent.length, 0);
      await settle();
      assert.equal(
        (await db().query('SELECT stop_candidate FROM events WHERE body IS NOT NULL')).rows[0].stop_candidate,
        chatId,
      );
      assert.equal(await deliverNext(api), false);
      await db().query(`INSERT INTO threads(id,name,is_group,selected,started_at,plans)
        SELECT 'other','Other',false,false,started_at,plans FROM threads WHERE id='dm';
        INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
        SELECT 'other',plan_id,revision,kind,due_at FROM deliveries WHERE chat_id='dm'`);
      assert(await deliverNext(api));
      assert.deepEqual(
        sent.map((m) => m.chatId),
        ['other'],
      );
      const next = notification('later', false, 'hello');
      api.messages = async () => [{ ...next.message, chatId }];
      await ingest(next);
      await db().query('UPDATE events SET run_at=now() WHERE id=$1', [next.eventId]);
      assert(await processNext(api));
      assert(await processNext(api));
      const t = await thread();
      assert(t.stopped && t.muted);
      assert.equal(t.history, null);
      assert.equal(await deliverNext(api), false);
      assert.equal(sent.length, 1);
    });

    test('a new canonical chat is enrolled only on demand and recovers a missed live proposal once', async () => {
      const invite = incoming('invite', true, `Lunch ${weekday(4)} at 3pm?`);
      const answer = incoming('answer', false, 'YeA');
      const start = (await db().query('SELECT enabled_at FROM organizer')).rows[0].enabled_at;
      const calls: (Date | undefined)[] = [];
      api.messages = async (_, id, after) => {
        assert.equal(id, chatId);
        calls.push(after);
        return [
          { ...invite.message, id: 'previous', at: new Date(start.getTime() - 86400000).toISOString() },
          invite.message,
          answer.message,
        ];
      };
      await settle(answer);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.getTime(), start.getTime() - 1);
      const t = await thread();
      assert.equal(t.selected, false);
      assert.equal(t.started_at.getTime(), start.getTime());
      assert.deepEqual(
        open<{ id: string }[]>(chatId, t.history!).map((m) => m.id),
        ['invite', 'answer'],
      );
      assert.equal(t.plans[0].status, 'confirming');
      assert.equal(await syncNext(api), false);
      await settle(invite, answer);
      assert.equal(calls.length, 1);
      assert(await deliverNext(api));
      assert.equal(sent[0].chatId, chatId);
      assert.equal(await deliverNext(api), false);
    });

    for (const group of [false, true]) {
      test(`verified ${group ? 'group' : 'DM'} aliases rekey queued events, route reactions and respect stop`, async () => {
        const invite = notification('proposal', true, `Lunch ${weekday(4)} at 3pm?`);
        const answer = notification('response', false, 'yes');
        const canonical = {
          id: chatId,
          group,
          name: 'Friends',
          peerId: group ? undefined : answer.message.senderId,
        };
        let pages = 0;
        let reads = 0;
        api.chat = async (_, id) => {
          if (id === alias && group) throw new ProviderError(404);
          return canonical;
        };
        api.chats = async () => {
          pages++;
          return { items: [{ ...canonical, lastMessageId: answer.message.id }], cursor: 'do-not-follow' };
        };
        api.messages = async (_, id) => {
          reads++;
          assert.equal(id, chatId);
          return [invite, answer].map((e) => ({ ...e.message, chatId }));
        };
        await settle(invite, answer);
        assert.equal(pages, group ? 1 : 0);
        assert.equal(reads, 1);
        assert.equal((await thread()).is_group, group);
        assert.equal((await db().query('SELECT id FROM threads')).rowCount, 1);
        assert.equal(
          (await db().query('SELECT chat_id FROM chat_routes WHERE verified')).rows[0].chat_id,
          chatId,
        );
        assert.equal((await db().query('SELECT 1 FROM events WHERE chat_id=$1', [alias])).rowCount, 0);
        assert(await deliverNext(api));
        assert.equal(sent[0].chatId, chatId);
        const votes = [true, false].map((self) => {
          const event = reaction('vote-' + self, self, sent[0].id);
          event.message.chatId = alias;
          return event;
        });
        await settle(...votes, ...votes);
        assert.equal((await thread()).plans[0].status, 'confirmed');
        await settle(notification('end', false, 'Stop reminders'));
        assert((await thread()).muted);
        await ingest(notification('ignored', true, 'hello'));
        assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
        assert.equal(await deliverNext(api), false);
      });
    }

    for (const match of ['exact', 'ambiguous', 'wrong message']) {
      test('timestamp-only group routing requires independent message proof - ' + match, async () => {
        const invite = notification('proposal', true, `Lunch ${weekday(4)} at 3pm?`);
        const group = { id: chatId, group: true, name: 'Friends', lastMessageAt: invite.message.at };
        let reads = 0;
        api.chat = async () => {
          throw new ProviderError(404);
        };
        api.chats = async () => ({
          items: match === 'ambiguous' ? [group, { ...group, id: 'another-group' }] : [group],
        });
        api.messages = async (_, id) => {
          reads++;
          assert.equal(id, chatId);
          return [{ ...invite.message, chatId, ...(match === 'wrong message' && { id: 'other' }) }];
        };
        await settle(invite);
        assert.equal(reads, match === 'ambiguous' ? 0 : 1);
        const expected = match === 'exact' ? 1 : 0;
        assert.equal((await db().query('SELECT 1 FROM chat_routes WHERE verified')).rowCount, expected);
        assert.equal((await db().query('SELECT 1 FROM threads WHERE is_group')).rowCount, expected);
        assert.equal(sent.length, 0);
      });
    }

    test('an alias cannot bypass a preexisting exclusion or fetch that chat’s messages', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,muted) VALUES($1,'Excluded',false,false,true)`,
        [chatId],
      );
      api.chat = async () => ({ id: chatId, name: 'Excluded', group: false });
      let reads = 0;
      api.messages = async () => {
        reads++;
        return [];
      };
      await settle(notification('blocked', false, 'yes'));
      assert.equal(reads, 0);
      assert.equal((await db().query('SELECT 1 FROM chat_routes')).rowCount, 0);
      assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
      assert.equal((await thread()).history, null);
    });

    test('unverified peer aliases cannot create a thread from an unrelated DM or a pre-activation message', async () => {
      const answer = notification('candidate', false, 'Yes');
      api.chat = async (_, id) => {
        if (id === alias) throw new ProviderError(400);
        return { id, group: false, name: 'Friend' };
      };
      api.messages = async (_, id) => [
        { ...answer.message, chatId: id, at: new Date(Date.now() - 86400000).toISOString() },
        { ...answer.message, chatId: id, text: 'No' },
      ];
      await settle(answer);
      await settle();
      await settle();
      for (const table of ['threads', 'chat_routes', 'deliveries'])
        assert.equal((await db().query('SELECT 1 FROM ' + table)).rowCount, 0);
      assert.equal((await db().query('SELECT 1 FROM events WHERE body IS NOT NULL')).rowCount, 0);
    });

    test('an unverified group stop cannot mute or indefinitely block a DM just because its author matches', async () => {
      await db().query(
        `INSERT INTO threads(id,name,is_group,selected,started_at,synced)
        VALUES($1,'Alex',false,true,now()-interval '1 minute',true)`,
        [chatId],
      );
      await agree();
      const stop = notification('unrelated', false, 'Stop');
      stop.message.senderId = chatId;
      api.chat = async (_, id) => {
        if (id === alias) throw new ProviderError(404);
        return { id, group: false, name: 'Alex' };
      };
      await settle(stop);
      assert.equal(
        (await db().query('SELECT stop_candidate FROM events WHERE body IS NOT NULL')).rows[0].stop_candidate,
        '',
      );
      assert.equal((await thread()).muted, false);
      assert.equal(await deliverNext(api), false);
      await db().query("UPDATE events SET received_at=now()-interval '16 seconds' WHERE body IS NOT NULL");
      assert(await deliverNext(api));
      assert.deepEqual(
        sent.map((m) => m.chatId),
        [chatId],
      );
    });

    test('an ambiguous group preview cannot authorize a thread and throttling never starts a search', async () => {
      const answer = notification('candidate', false, 'Yes');
      let pages = 0;
      let reads = 0;
      api.chat = async () => {
        throw new ProviderError(404);
      };
      api.chats = async () => {
        pages++;
        return {
          items: ['a', 'b'].map((id) => ({ id, name: id, group: true, lastMessageId: answer.message.id })),
        };
      };
      api.messages = async () => {
        reads++;
        return [];
      };
      await settle(answer);
      api.chat = async () => {
        throw new ProviderError(429, 300);
      };
      await settle();
      assert.equal(pages, 1);
      assert.equal(reads, 0);
      assert.equal((await db().query('SELECT 1 FROM threads')).rowCount, 0);
      assert.equal(
        (await db().query("SELECT 1 FROM events WHERE run_at>now()+interval '4 minutes'")).rowCount,
        1,
      );
    });
  });

  describe('webhook chat IDs different from the selected Instagram DM', () => {
    const alias = 'webhook-thread';
    function webhook(id: string, self: boolean, text: string) {
      const event = incoming(id, self, text);
      event.message.chatId = alias;
      if (!self) event.message.senderId = chatId;
      return event;
    }

    function lookup(messages: RemoteMessage[]) {
      const calls: string[][] = [];
      api.chat = async (_, id) => ({ id, name: 'Alex', group: false, peerId: chatId });
      api.messages = async (account, chat) => {
        calls.push([account, chat]);
        return messages;
      };
      return calls;
    }

    async function bind() {
      const invite = webhook('invite', true, `Lunch ${weekday(4)} at 3pm?`);
      const answer = webhook('answer', false, 'yea');
      const calls = lookup([invite, answer].map(({ message }) => ({ ...message, chatId })));
      await ingest(invite);
      assert.equal(await discoverNext(api), false, 'outgoing messages alone do not prove a peer');
      await ingest(answer);
      assert.equal((await db().query('SELECT * FROM events WHERE body IS NOT NULL')).rowCount, 0);
      assert(await discoverNext(api));
      assert.deepEqual(calls, [[accountId, chatId]]);
      assert(await processNext(api));
      assert(await processNext(api));
      assert.equal(await processNext(api), false);
      const { plans, history } = await thread();
      assert.equal(plans.length, 1);
      assert.equal(plans[0].status, 'confirming');
      assert.deepEqual(
        open<{ id: string }[]>(chatId, history!).map((m) => m.id),
        ['invite', 'answer'],
      );
      return { invite, answer, calls };
    }

    test('recovers the owner proposal, binds only the proven alias and confirms once on replay', async () => {
      const { invite, answer, calls } = await bind();
      await drain(invite, answer, { ...answer, eventId: 'new-delivery-id' });
      assert.equal(await discoverNext(api), false);
      assert.equal(calls.length, 1);
      assert(await deliverNext(api));
      assert.equal(sent[0].chatId, chatId);
      assert.match(sent[0].text, invitePattern);
      const readsAfterSend = calls.length;
      await drain(webhook('my-yes', true, 'yes'), webhook('their-yes', false, 'yes'));
      assert.deepEqual((await thread()).plans[0].yes, []);
      const votes = [webhook('my-vote', true, '❤'), webhook('their-vote', false, '❤️')].map((event) => ({
        ...event,
        kind: 'reaction' as const,
        removed: false,
        message: { ...event.message, replyTo: sent[0].id },
      }));
      await drain(...votes, ...votes);
      const { plans, history } = await thread();
      assert.equal(plans.length, 1);
      assert.equal(plans[0].status, 'confirmed');
      assert.equal(plans[0].yes.length, 2);
      assert.deepEqual(
        open<{ id: string }[]>(chatId, history!).map((m) => m.id),
        ['invite', 'answer', 'my-yes', 'their-yes'],
      );
      assert.equal(await discoverNext(api), false);
      assert.equal(calls.length, readsAfterSend);
      await expectReceipt('locked');
      assert.equal(sent.length, 2);
      assert.equal((await db().query("SELECT * FROM deliveries WHERE kind='remind'")).rowCount, 1);
    });

    for (const kind of ['update', 'delete'] as const) {
      test(`forwards a verified alias ${kind} to the canonical DM without another lookup`, async () => {
        const { calls } = await bind();
        const altered = webhook('answer', false, kind === 'update' ? 'Maybe' : '');
        if (kind === 'delete') altered.message.senderId = '';
        await drain({ ...altered, kind, eventId: 'changed' });
        assert.equal((await thread()).plans[0].status, 'cancelled');
        assert.equal(await discoverNext(api), false);
        assert.equal(calls.length, 1);
        assert.equal(await deliverNext(api), false);
        assert.equal(sent.length, 0);
      });
    }

    for (const field of ['id', 'senderId', 'text'] as const) {
      test(`does not bind a group or another chat on a mismatched ${field}`, async () => {
        const unrelated = webhook('group-yes', false, 'yea');
        const calls = lookup([{ ...unrelated.message, chatId, [field]: 'different' }]);
        await ingest(unrelated);
        await discoverNext(api);
        assert.deepEqual(calls, [[accountId, chatId]]);
        await ingest(webhook('self-after-failed-proof', true, 'never store this'));
        assert.equal((await db().query('SELECT * FROM events WHERE body IS NOT NULL')).rowCount, 0);
        assert.equal((await thread()).history, null);
        assert.equal(await deliverNext(api), false);
        assert.equal(sent.length, 0);
      });
    }

    for (const blocked of ['muted', 'paused'] as const) {
      const block =
        blocked === 'muted' ? 'UPDATE threads SET muted=true' : 'UPDATE organizer SET paused=true';
      test(`${blocked} pilot never looks up or queues an unverified alias`, async () => {
        const calls = lookup([]);
        await db().query(block);
        await ingest(webhook('blocked', false, 'yea'));
        assert.equal(await discoverNext(api), false);
        assert.deepEqual(calls, []);
        assert.equal((await db().query('SELECT * FROM events WHERE body IS NOT NULL')).rowCount, 0);
      });

      test(`verified aliases cannot bypass a ${blocked} pilot`, async () => {
        const { calls } = await bind();
        await db().query(block);
        await ingest(webhook('blocked', false, 'yes'));
        await ingest(webhook('mine', true, 'yes'));
        assert.equal((await db().query('SELECT * FROM events WHERE body IS NOT NULL')).rowCount, 0);
        assert.equal(await discoverNext(api), false);
        assert.equal(calls.length, 1);
        assert.equal(sent.length, 0);
      });
    }
  });
});
