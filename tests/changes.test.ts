import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, receiptText, reminderText, type Message, type Plan } from '../src/planner';

const now = '2027-01-04T18:00:00.000Z';
const defaults = {
  now,
  timeZone: 'America/Vancouver',
  organizer: 'Matthew Chan',
  backfill: false,
  group: false,
};
const msg = (id: string, text: string, senderId = 'friend', replyTo?: string, at = now): Message => ({
  id,
  text,
  senderId,
  replyTo,
  at,
});
const run = (history: Message[], ...plans: Plan[]) => evaluate({ ...defaults, history, plans }, null);
const lunch = msg('a', 'Lunch Friday at 3pm?', 'owner');
const yes = msg('b', 'yea');
const first = [lunch, yes];
const signoff = "\n- matthew's personal assistant";
const prompt = (detail: string) => 'so just to confirm:\n\n' + detail + '?\n\n❤️ to confirm' + signoff;

async function round(change: Partial<Plan> = {}): Promise<Plan> {
  const plan = (await run(first)).plans[0];
  return {
    ...plan,
    promptId: 'old',
    promptAt: now,
    yes: ['owner'],
    reactionYes: ['owner'],
    reactionAt: { owner: now },
    ...change,
  };
}

test('venue is optional and later details replace the same round in any live state', async () => {
  assert.equal((await run(first)).prompts[0].text, prompt('lunch on friday, jan 8 at 3pm'));
  for (const status of ['confirming', 'confirmed', 'checking', 'reconfirmed'] as const) {
    const plan = await round({ status, receiptId: 'prior-receipt' });
    const where = msg('c', 'let’s meet at The Keg');
    const result = await run([...first, where], plan);
    const [updated] = result.plans;
    assert.equal(result.plans.length, 1);
    assert.equal(updated.id, plan.id);
    assert.equal(updated.revision, plan.revision + 1);
    assert.equal(updated.startsAt, plan.startsAt);
    assert.equal(updated.status, 'confirming');
    assert.equal(updated.location, 'The Keg');
    assert.deepEqual(updated.yes, []);
    assert.equal(updated.reactionYes, undefined);
    assert.equal(updated.reactionAt, undefined);
    assert.equal(updated.promptId, undefined);
    assert.equal(updated.receiptId, undefined);
    assert.equal(updated.reminderAt, '2027-01-07T22:00:00.000Z');
    assert.deepEqual(result.prompts, [
      { planId: plan.id, text: prompt('lunch on friday, jan 8 at 3pm\nat The Keg') },
    ]);
    assert.match(receiptText(updated, defaults.organizer), /at The Keg\./);
    assert.match(reminderText(updated, defaults.organizer), /at The Keg\?/);
    assert.deepEqual((await run([where], updated)).prompts, []);
    assert.deepEqual((await run([msg('d', 'at the keg')], updated)).prompts, []);
  }
});

test('a venue can be in the invitation, in its own bubble or in an affirmative reply', async () => {
  for (const history of [
    [msg('a', 'Lunch at The Keg on Friday at 3pm?', 'owner'), yes],
    [lunch, msg('place', 'at The Keg', 'owner'), yes],
    [
      msg('a', 'Lunch?', 'owner'),
      msg('b', 'Friday', 'owner'),
      msg('c', 'at 3pm', 'owner'),
      msg('d', 'at The Keg', 'owner'),
      msg('e', 'sure'),
    ],
    [lunch, msg('b', 'yes, at The Keg')],
  ]) {
    let calls = 0;
    const result = await evaluate({ ...defaults, history, plans: [] }, async ({ proposal, response }) => {
      calls++;
      assert.doesNotMatch(proposal + response, /keg/i);
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(result.prompts[0]?.text, prompt('lunch on friday, jan 8 at 3pm\nat The Keg'));
    assert.deepEqual(
      result.plans[0].evidence,
      history.map((m) => m.id),
    );
  }
});

test('venue talk cannot create a second lunch or move a meeting by itself', async () => {
  const plan = await round();
  for (const text of [
    'where should we meet?',
    'how about Earls?',
    'how about The Keg or Earls?',
    'i work at Earls',
    'I love Starbucks',
    'what about parking at Metrotown?',
    'Starbucks is closed',
    'maybe at The Keg',
    'did you have lunch at The Keg?',
    'I’m at Starbucks',
    'How about coffee instead?',
    'my flight is at 4pm instead',
    'Sounds Good',
    'let’s do homework',
    'let’s do takeout',
  ]) {
    const history = [...first, msg('place', text, 'owner')];
    assert.deepEqual(await run(history, plan), { plans: [plan], prompts: [] }, text);
    assert.deepEqual(await run([history.at(-1)!, msg('extra', 'yes')]), { plans: [], prompts: [] }, text);
  }
  const ask = msg('q', 'where should we meet?', 'owner');
  const place = msg('place', 'Metrotown');
  assert.equal((await run([ask, place], plan)).plans[0].location, 'Metrotown');
  const proposal = msg('place', 'how about Earls?');
  for (const reply of [
    msg('b2', 'yes'),
    msg('b2', 'maybe', 'owner'),
    msg('b2', 'yes', 'owner', 'unrelated'),
  ]) {
    assert.deepEqual(await run([proposal, reply], plan), { plans: [plan], prompts: [] });
  }
  const quoted = await run([proposal, msg('b2', 'yes', 'owner', 'place')], plan);
  assert.equal(quoted.plans[0].location, 'Earls');
  for (const history of [[proposal], [ask, msg('place', 'Metrotown?')]]) {
    const update = await run([...history, msg('b2', 'sounds good', 'owner')], plan);
    assert.equal(update.prompts.length, 1);
    assert.equal(update.plans[0].location, history.length === 1 ? 'Earls' : 'Metrotown');
    assert.ok(update.plans[0].evidence.includes('place'));
  }
});

test('agreeing to a restaurant for someone else leaves our lunch and votes untouched', async () => {
  const plan = await round();
  const other = msg('parents', 'Where should my parents eat?', 'owner');
  const suggestion = msg('offer', 'how about Earls?', 'friend', other.id);
  for (const replyTo of [undefined, suggestion.id]) {
    const agreed = msg('agree', 'yes', 'owner', replyTo);
    assert.deepEqual(await run([...first, other, suggestion, agreed], plan), { plans: [plan], prompts: [] });
    const question = msg('where', 'Where should we meet?', 'owner', 'old');
    for (const id of [question.id, 'old', lunch.id]) {
      const result = await run([...first, question, { ...suggestion, replyTo: id }, agreed], plan);
      assert.equal(result.plans[0].location, 'Earls');
      assert.equal(result.prompts.length, 1);
    }
  }
});

test('the exact withdrawal in the screenshot asks one question and pauses the old round', async () => {
  for (const text of [
    'nah i actually have to cancel',
    'Nah, I actually have to cancel.',
    'Sorry, I need to cancel',
  ]) {
    const plan = await round();
    const withdrawal = msg('c', text);
    const result = await run([...first, withdrawal], plan);
    const [pending] = result.plans;
    assert.equal(pending.status, 'deciding', text);
    assert.equal(pending.reminderAt, null);
    assert.deepEqual(pending.yes, []);
    assert.equal(pending.promptId, undefined);
    assert.deepEqual(result.prompts, [
      { planId: plan.id, text: 'oh ok, are we gonna reschedule or just cancel?' + signoff },
    ]);
    assert.deepEqual(await run([withdrawal, msg('d', text, 'owner')], pending), {
      plans: [pending],
      prompts: [],
    });
    for (const choice of ['just cancel', 'js cancel', 'cancel it', '/cancel']) {
      const final = await run([withdrawal, msg('e', choice, 'owner')], pending);
      assert.equal(final.plans[0].status, 'cancelled');
      assert.equal(
        final.prompts[0].text,
        'got it, lunch is cancelled. no more reminders for this one.' + signoff,
      );
      assert.deepEqual((await run([msg('f', 'ok', 'owner')], final.plans[0])).prompts, []);
    }
  }
});

test('rescheduling with no place waits for the owner and requires fresh hearts', async () => {
  const plan = await round();
  const cancel = msg('c', 'nah i actually have to cancel');
  const choice = (await run([cancel], plan)).plans[0];
  for (const [from, text] of [
    [plan, 'nah I actually have to reschedule'],
    [choice, 'reschedule'],
  ] as const) {
    const request = msg('d', text);
    const result = await run([request], from);
    assert.equal(result.plans[0].status, 'rescheduling');
    assert.equal(result.prompts[0].text, 'no worries, what day and time work for lunch instead?' + signoff);
    const change = msg('e', 'Saturday at 4pm?');
    const proposal = await run([request, change], result.plans[0]);
    assert.equal(proposal.plans[0].status, 'approving');
    assert.equal(
      proposal.prompts[0].text,
      'matthew, does this change work for you?\n\nlunch on saturday, jan 9 at 4pm\n\nreply “ok” and i’ll ask everyone to confirm.' +
        signoff,
    );
    const pending = { ...proposal.plans[0], followUpId: 'ask', followUpAt: now };
    for (const answer of [
      msg('f', 'ok'),
      msg('f', 'yes', 'owner'),
      msg('f', '❤️', 'owner'),
      msg('f', 'ok', 'owner', 'old'),
      msg('f', 'ok?', 'owner'),
      msg('f', 'not ok', 'owner'),
      msg('f', 'ok', 'owner', undefined, '2027-01-04T19:00:00Z'),
    ]) {
      assert.deepEqual(await run([change, answer], pending), { plans: [pending], prompts: [] }, answer.text);
    }
    const talk = msg('talk', 'did you get my email?');
    assert.deepEqual((await run([change, talk, msg('f', 'ok', 'owner')], pending)).prompts, []);
    for (const history of [
      [change, msg('f', 'ok', 'owner')],
      [change, talk, msg('f', 'okay', 'owner', 'ask')],
    ]) {
      const accepted = await run(history, pending);
      assert.deepEqual(accepted.prompts, [
        { planId: plan.id, text: prompt('lunch on saturday, jan 9 at 4pm') },
      ]);
      assert.equal(accepted.plans[0].status, 'confirming');
      assert.deepEqual(accepted.plans[0].yes, []);
    }
  }
});

test('one-field edits preserve other details and require the organizer even if they proposed the change', async () => {
  const plan = await round({ location: 'The Keg', status: 'confirmed' });
  for (const [request, detail] of [
    ['change the time to 4?', 'friday, jan 8 at 4pm\nat The Keg'],
    ['can we do 4pm instead?', 'friday, jan 8 at 4pm\nat The Keg'],
    ['change the date to saturday', 'saturday, jan 9 at 3pm\nat The Keg'],
    ['nah i actually have to reschedule to saturday', 'saturday, jan 9 at 3pm\nat The Keg'],
    ['switch to Metrotown', 'friday, jan 8 at 3pm\nat Metrotown'],
    ['change the location to Earls', 'friday, jan 8 at 3pm\nat Earls'],
    ['can we do Saturday at 4pm at Starbucks instead?', 'saturday, jan 9 at 4pm\nat Starbucks'],
  ]) {
    const edit = msg('edit', request, 'owner');
    const proposal = await run([edit], plan);
    const pending = proposal.plans[0];
    assert.equal(pending.status, 'approving', request);
    assert.ok(proposal.prompts[0].text.includes('lunch on ' + detail), request);
    assert.doesNotMatch(proposal.prompts[0].text, /❤️/);
    const approved = await run([edit, msg('owner-ok', 'ok', 'owner')], pending);
    assert.equal(approved.prompts[0].text, prompt('lunch on ' + detail));
  }
});

test('a revised proposal supersedes older approvals, and other participants cannot edit uninvited', async () => {
  const plan = await round({ location: 'The Keg' });
  const edit = msg('e', 'change the location');
  const details = await run([edit], plan);
  assert.equal(details.prompts[0].text, 'where should we meet for lunch?' + signoff);
  const proposed = (await run([edit, msg('f', 'Metrotown')], details.plans[0])).plans[0];
  assert.equal(proposed.status, 'approving');
  const other = msg('g', 'actually 4pm');
  const updated = (await run([other], { ...proposed, followUpId: 'a1' })).plans[0];
  assert.equal(updated.location, 'Metrotown');
  assert.equal(updated.status, 'approving');
  for (const replyTo of ['a1', 'f']) {
    assert.deepEqual((await run([other, msg('h', 'ok', 'owner', replyTo)], updated)).prompts, []);
  }
  for (const text of [
    'nah i actually have to cancel',
    'let’s meet at Starbucks',
    'reschedule',
    'change the time to 4pm',
    'ok',
  ]) {
    assert.deepEqual(await run([msg('i', text, 'outsider')], updated), { plans: [updated], prompts: [] });
  }
  const dinner = { ...plan, id: 'dinner', title: 'Dinner', promptId: 'other', evidence: ['supper'] };
  assert.deepEqual((await run([msg('j', 'reschedule')], plan, dinner)).prompts, []);
  const targeted = await run([msg('k', 'reschedule', 'friend', 'old')], plan, dinner);
  assert.equal(targeted.plans[0].status, 'rescheduling');
  assert.deepEqual(targeted.plans[1], dinner);
});

test('a separate invitation owns its own venue even with another plan open', async () => {
  const plan = await round();
  const dinner = msg('d', 'Dinner Saturday at 7pm?', 'owner');
  const place = msg('p', 'at Earls', 'owner');
  const history = [...first, dinner, place];
  assert.deepEqual(await run(history, plan), { plans: [plan], prompts: [] });
  const result = await run([...history, msg('answer', 'yeah')], plan);
  assert.equal(result.plans.length, 2);
  assert.deepEqual(result.plans[0], plan);
  assert.equal(result.plans[1].title, 'Dinner');
  assert.equal(result.plans[1].location, 'Earls');
});
