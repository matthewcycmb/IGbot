import assert from 'node:assert/strict';
import test from 'node:test';
import { applyReaction } from '../src/planner/reactions';
import {
  botReminders,
  confirmationText,
  evaluate,
  receiptText,
  reminderText,
  type Evaluation,
  type Message,
  type Plan,
} from '../src/planner';

const now = '2027-01-04T19:00:00.000Z';
const group: Evaluation = {
  history: [],
  plans: [],
  timeZone: 'America/Vancouver',
  organizer: 'Matthew',
  now,
  group: true,
  bot: true,
  backfill: false,
};
const msg = (id: string, senderId: string, text: string): Message => ({ id, senderId, text, at: now });
const invite = msg('a', 'alice', 'sushi Friday at 7?');
const reply = msg('b', 'bob', 'I’m down');
const run = (history = [invite, reply], plans: Plan[] = [], overrides: Partial<Evaluation> = {}) =>
  evaluate({ ...group, history, plans, ...overrides }, null);

test('an invitation and another human’s answer create a two-person heart prompt', async () => {
  const {
    plans: [plan],
    prompts,
  } = await run();
  assert.equal(plan.bot, true);
  assert.deepEqual(plan.participants, ['alice', 'bob']);
  assert.deepEqual(plan.yes, []);
  assert.equal(plan.location, undefined);
  assert.equal(plan.status, 'confirming');
  assert.equal(plan.startsAt, '2027-01-09T02:00:00.000Z');
  assert.equal(plan.reminderAt, '2027-01-08T02:00:00.000Z');
  assert.equal(plan.secondReminderAt, '2027-01-09T00:00:00.000Z');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].text, /sushi on friday, jan 8 at 7pm/);
  assert.match(prompts[0].text, /react ❤️.*24h and 2h/);
  assert.doesNotMatch(prompts[0].text, /matthew|assistant/i);
  for (const planState of [plan, { ...plan, promptId: 'prompt' }]) {
    const join = await run([invite, reply, msg('c', 'charlie', 'yes')], [planState]);
    assert.deepEqual(join, { plans: [planState], prompts: [] });
  }
});

test('group reminders lead with the activity and timing, with no follow-up vote or sign-off', async () => {
  const [p] = (await run()).plans;
  const plan = { ...p, location: 'Miku' };
  assert.equal(
    confirmationText(plan, 'Matthew'),
    'sushi on friday, jan 8 at 7pm · Miku?\nyou two, react ❤️ here to lock it in. i’ll ping you 24h and 2h before',
  );
  assert.equal(reminderText(plan, 'Matthew', true), 'sushi in 2h 👋\nfriday, jan 8 at 7pm · Miku');
  assert.equal(
    receiptText(plan, 'Matthew'),
    'locked in! sushi on friday, jan 8 at 7pm · Miku\ni’ll ping you 24h and 2h before · /cancel to call it off',
  );
  const late = { ...plan, reminderAt: null, secondReminderAt: null };
  assert.match(receiptText(late, 'Matthew'), /too close for a reminder/);
  assert.doesNotMatch(receiptText(late, 'Matthew'), /i’ll ping/);
});

test('speaker perspective in plan updates keeps the original name and venue intact', async () => {
  const [base] = (await run()).plans;
  const plan = { ...base, title: 'our dinner', location: 'My Thai' };
  for (const text of [confirmationText(plan, ''), receiptText(plan, ''), reminderText(plan, '')]) {
    assert.match(text, /your dinner/);
    assert.match(text, /My Thai/);
  }
  assert.equal(plan.title, 'our dinner');
  const personal = { ...base, group: false, title: 'my appointment', location: 'my office' };
  assert.match(confirmationText(personal, ''), /your appointment .*your office/);
});

test('a withdrawn guest heart cannot return through a delayed or tied webhook', async () => {
  const [base] = (await run()).plans;
  for (const replacement of ['❤️', '👍']) {
    const plan: Plan = structuredClone({ ...base, openInvite: true, participants: ['alice'] });
    const vote = { text: '❤️', at: now };
    const earlier = { ...vote, at: '2027-01-04T18:59:59.000Z' };
    const later = { ...vote, at: '2027-01-04T19:00:01.000Z' };
    assert(applyReaction(plan, 'alice', vote));
    assert(applyReaction(plan, 'bob', { ...vote, text: replacement }, replacement === '❤️'));
    assert.equal(applyReaction(plan, 'bob', earlier), false);
    assert.equal(applyReaction(plan, 'bob', vote), false);
    assert.deepEqual(plan.participants, ['alice']);
    assert.deepEqual(plan.yes, ['alice']);
    assert.equal(plan.status, 'confirming');
    assert(applyReaction(plan, 'bob', later));
    assert.equal(plan.status, 'confirmed');
  }
});

test('self, single-sender and uncertain conversations never initiate a plan', async () => {
  for (const history of [
    [invite, { ...reply, senderId: 'owner' }],
    [{ ...invite, senderId: 'owner' }, reply],
    [invite, { ...reply, senderId: 'alice' }],
    [invite, { ...reply, text: 'maybe' }],
    [{ ...invite, text: 'sushi Friday or Saturday at 7?' }, reply],
    [{ ...invite, text: 'sushi Friday?' }, reply],
  ])
    assert.deepEqual(await run(history), { plans: [], prompts: [] });
  const between = await run([invite, msg('bot', 'owner', 'hello'), reply]);
  assert.deepEqual(between.plans[0].evidence, ['a', 'b']);
  assert.equal((await run([msg('stop', 'owner', 'stop')])).mute, undefined);
  assert.equal((await run([msg('stop', 'bob', 'stop')])).mute, true);
  assert.deepEqual((await run([invite, reply], [], { bot: false })).plans, []);
  assert.deepEqual((await run([invite, reply], [], { group: false })).plans, []);
});

test('only participants can edit and cancel, changes immediately request fresh hearts', async () => {
  const [p] = (await run()).plans;
  const plan: Plan = {
    ...p,
    status: 'confirmed',
    yes: p.participants,
    reactionYes: p.participants,
    promptId: 'prompt',
    receiptId: 'receipt',
    reactionAt: { alice: now, bob: now },
  };
  for (const text of ['move it to 8', '/cancel']) {
    assert.deepEqual(await run([msg('c', 'eve', text)], [plan]), { plans: [plan], prompts: [] });
  }
  const changed = await run([msg('c', 'bob', 'Can we do Saturday at 8 instead?')], [plan]);
  const [next] = changed.plans;
  assert.equal(next.id, plan.id);
  assert.equal(next.revision, plan.revision + 1);
  assert.equal(next.status, 'confirming');
  assert.equal(next.startsAt, '2027-01-10T03:00:00.000Z');
  assert.equal(next.reminderAt, '2027-01-09T03:00:00.000Z');
  assert.equal(next.secondReminderAt, '2027-01-10T01:00:00.000Z');
  assert.deepEqual(next.yes, []);
  assert.equal(next.reactionAt, undefined);
  assert.equal(next.reactionYes, undefined);
  assert.equal(next.promptId, undefined);
  assert.equal(next.receiptId, undefined);
  assert.match(changed.prompts[0].text, /8pm[\s\S]*react ❤️/);
  const placed = await run([msg('d', 'alice', 'at Miku')], changed.plans);
  assert.equal(placed.plans[0].location, 'Miku');
  assert.match(placed.prompts[0].text, /Miku/);
  const cancelled = await run([msg('e', 'bob', '/cancel sushi')], placed.plans);
  assert.equal(cancelled.plans[0].status, 'cancelled');
  assert.equal(cancelled.plans[0].reminderAt, null);
  assert.equal(cancelled.plans[0].secondReminderAt, null);
  assert.doesNotMatch(cancelled.prompts[0].text, /matthew|assistant/i);
});

test('group reminders skip elapsed offsets and never request another vote', async () => {
  const [plan] = (await run()).plans;
  const short = { ...plan, ...botReminders(plan, '2027-01-08T02:00:00.000Z') };
  assert.equal(short.reminderAt, plan.secondReminderAt);
  assert.equal(short.secondReminderAt, null);
  assert.doesNotMatch(receiptText(short, 'Matthew'), /24h/);
  assert.match(reminderText(short, 'Matthew'), /in 2h/);
  assert.deepEqual(botReminders(plan, '2027-01-09T00:00:00.000Z'), {
    reminderAt: null,
    secondReminderAt: null,
  });
  for (const second of [false, true]) {
    const text = reminderText(plan, 'Matthew', second);
    assert.match(text, second ? /in 2h/ : /in 24h/);
    assert.doesNotMatch(text, /matthew|assistant|❤️|confirm|still good/i);
  }
  // In Los Angeles, the previous local day here is only 23 elapsed hours earlier.
  const dst = { ...plan, startsAt: '2027-03-15T02:00:00.000Z', timeZone: 'America/Los_Angeles' };
  assert.equal(botReminders(dst, now).reminderAt, '2027-03-14T02:00:00.000Z');
});

test('an open invitation explains the two votes and respects one custom lead time', async () => {
  const [p] = (await run()).plans;
  const plan = { ...p, openInvite: true, participants: ['alice'], leadMinutes: 45 };
  Object.assign(plan, botReminders(plan, now));
  assert.equal(plan.reminderAt, '2027-01-09T01:15:00.000Z');
  assert.equal(plan.secondReminderAt, null);
  const text = confirmationText(plan, 'Matthew');
  assert.match(text, /❤️.*one friend/);
  assert.match(text, /45 min/);
  assert.doesNotMatch(text, /24h|2h/);
  const changed = await run([msg('c', 'alice', 'move it to 8')], [plan]);
  assert.equal(changed.plans[0].reminderAt, '2027-01-09T02:15:00.000Z');
  assert.equal(changed.plans[0].secondReminderAt, null);
  assert.deepEqual(botReminders(plan, '2027-01-09T01:30:00.000Z'), {
    reminderAt: null,
    secondReminderAt: null,
  });
});
