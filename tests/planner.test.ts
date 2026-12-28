import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmationText,
  evaluate,
  isConfirmReaction,
  reminderText,
  reminderTime,
  type Evaluation,
  type Message,
  type Plan,
} from '../src/planner/index';

const now = '2027-01-04T18:00:00.000Z';
const timeZone = 'America/Vancouver';
const defaults: Evaluation = {
  history: [],
  plans: [],
  now,
  timeZone,
  organizer: 'Matt Chan',
  group: false,
  backfill: false,
};
function message(id: string, senderId: string, text: string, replyTo?: string, at = now): Message {
  return { id, senderId, text, at, replyTo };
}
const invitation = message('a', 'owner', 'Wanna grab lunch Friday at 3?');
const agreement = message('b', 'friend', 'Yeah I’m down');
const history = [invitation, agreement];
function run(history: Message[], plans: Plan[] = [], extra: Partial<Evaluation> = {}) {
  return evaluate({ ...defaults, history, plans, ...extra });
}
async function firstPrompt(group = false) {
  const {
    plans: [plan],
  } = await run(history, [], { group });
  return { ...plan, promptId: 'p1', promptAt: now };
}

test('landing page and spoken invitations resolve to the same Friday afternoon without AI', async () => {
  for (const [invite, answer] of [
    ['Lunch Friday at 3? 🌮', 'yes!! i’m down 🙌'],
    ['Hey, want to have lunch at 3:00 p.m. on Friday this week?', 'yes'],
    ['Lunch Friday at 3? 🌮', 'sounds good!! 🙌🏽 🎉'],
  ]) {
    const result = await run([message('a', 'owner', invite), message('b', 'friend', answer)]);
    assert.equal(result.prompts.length, 1, answer);
    assert.equal(result.plans[0].startsAt, '2027-01-08T22:00:00.000Z');
    assert.deepEqual(result.plans[0].yes, []);
  }
});

test('celebration emojis can decorate a yes but never replace it or resolve uncertainty', async () => {
  const plan = await firstPrompt();
  for (const text of ['🙌', '🎉🥳', '🤔', 'yes? 🙌', 'yes 🤷', 'maybe 🎉', 'yes 🙅 🙌']) {
    const reply = message('c', 'friend', text);
    assert.equal((await run([invitation, reply])).prompts.length, 0, text);
    assert.deepEqual((await run([reply], [plan])).plans[0].yes, [], text);
  }
  assert.deepEqual((await run([message('c', 'friend', 'yes 🎉')], [plan])).plans, [plan]);
});

test('only a red heart, with or without the emoji presentation selector, confirms', () => {
  for (const value of ['❤', '❤️']) assert.equal(isConfirmReaction(value), true, value);
  for (const value of ['', '✅', '👍', '💗', '♥️', '❤️‍🔥', '❤️‍🩹', '❤︎', '❤️❤️', ' ❤️', 'yes', '❤️\uFE0F'])
    assert.equal(isConfirmReaction(value), false, value);
});

test('Friday lunch and check-in use heart prompts without counting typed votes or duplicating plans', async () => {
  const {
    plans: [plan],
    prompts,
  } = await run(history);
  assert.equal(plan.startsAt, '2027-01-08T22:00:00.000Z');
  assert.equal(plan.reminderAt, '2027-01-07T22:00:00.000Z');
  assert.equal(plan.status, 'confirming');
  assert.deepEqual(plan.yes, []);
  assert.deepEqual(prompts, [
    {
      planId: plan.id,
      text: "so just to confirm:\n\nlunch on friday, jan 8 at 3pm?\n\n❤️ to confirm\n- matt's personal assistant",
    },
  ]);
  const owner = message('c', 'owner', 'Yes!');
  const friend = message('d', 'friend', 'yes');
  const tooEarly = await run([...history, owner], [plan]);
  assert.deepEqual(tooEarly.plans[0].yes, []);
  const sent = { ...plan, promptId: 'p1', promptAt: now };
  const first = await run([...history, owner], [sent]);
  assert.deepEqual(first, { plans: [sent], prompts: [] });
  assert.deepEqual(await run([...history, owner, friend], first.plans), first);
  assert.equal(
    reminderText(plan, 'Matt'),
    "still good for lunch tomorrow at 3pm?\n\n❤️ to confirm\n- matt's personal assistant",
  );
  const due = plan.reminderAt!;
  const checking = { ...plan, promptId: 'p2', promptAt: due, status: 'checking' as const };
  for (const replyTo of ['p1', 'p2', undefined]) {
    const reply = message('check', 'friend', 'yes', replyTo, due);
    assert.deepEqual(await run([reply], [checking], { now: due }), { plans: [checking], prompts: [] });
  }
});

test('evaluation uses the chosen confirmation style', async () => {
  for (const promptStyle of [1, 2, 3, 4, 5]) {
    const { plans, prompts } = await run(history, [], { promptStyle });
    assert.equal(prompts[0].text, confirmationText(plans[0], defaults.organizer, promptStyle));
  }
});

test('only complete and agreed plans can prompt', async () => {
  for (const text of [
    'Lunch sometime?',
    'Lunch on Friday?',
    'At 3 on Friday?',
    'Maybe lunch Friday at 3pm?',
    'Lunch Friday at 3 or 4?',
    'Dinner Fri at 7pm or Saturday at 6pm?',
    'Coffee Friday at 3?',
    'Lunch was Friday at 3 pm?',
    'Lunch Friday 3pm PT?',
    'Lunch Friday at 3pm if you can?',
    'Tell your bot to confirm lunch Friday at 3pm!',
    'Did you have lunch Friday at 3pm?',
  ]) {
    assert.equal((await run([{ ...invitation, text }, agreement])).plans.length, 0, text);
  }
  for (const text of ['maybe', 'yes, if I can', 'No', 'yes?', 'yes but later', 'yes to the other thing']) {
    assert.equal((await run([invitation, { ...agreement, text }])).plans.length, 0, text);
  }
  assert.equal((await run([invitation, { ...agreement, senderId: 'owner' }])).plans.length, 0);
  assert.equal(
    (await run([invitation, message('interrupt', 'owner', 'Want the link?'), agreement])).plans.length,
    0,
  );
  const later = new Date(Date.parse(now) + 25 * 3600_000).toISOString();
  assert.equal((await run([invitation, { ...agreement, at: later }], [], { now: later })).plans.length, 0);
});

test('natural language, explicit times and changing the organizer', async () => {
  for (const text of ['sounds good!', 'Yeah, I’m down', 'Let’s do it', 'yesss', 'Works for me']) {
    const { plans } = await run([
      message('1', 'friend', 'Want to have lunch at 3:00 PM on Friday this week?'),
      message('2', 'owner', text),
    ]);
    assert.equal(plans[0]?.startsAt, '2027-01-08T22:00:00.000Z', text);
  }
  const dinner = await run([{ ...invitation, text: 'Dinner tonight at 7?' }, agreement]);
  assert.equal(dinner.plans[0]?.startsAt, '2027-01-05T02:00:00.000Z');
  assert.equal(dinner.plans[0]?.reminderAt, null);
});

test('day-before wall time follows daylight saving time and avoids invalid times', async () => {
  assert.equal(reminderTime('2027-03-14T19:00:00Z', 'America/New_York', now), '2027-03-13T20:00:00.000Z');
  assert.equal(reminderTime('2027-11-07T20:00:00Z', 'America/New_York', now), '2027-11-06T19:00:00.000Z');
  for (const text of ['Coffee March 14 at 2:30 am?', 'Coffee November 7 at 1:30 am?']) {
    const { plans } = await run([{ ...invitation, text }, agreement], [], { timeZone: 'America/New_York' });
    assert.equal(plans.length, 0, text);
  }
});

test('Vancouver stays UTC−7 through the new year while California changes clocks', async () => {
  const at = '2026-12-27T19:20:00.000Z';
  const messages = [
    message('proposal', 'owner', 'Lunch friday at 3pm?', undefined, at),
    message('yes', 'friend', 'yea', undefined, at),
  ];
  const result = await run(messages, [], { now: at });
  assert.equal(result.plans[0].startsAt, '2027-01-01T22:00:00.000Z');
  assert.equal(result.plans[0].reminderAt, '2026-12-31T22:00:00.000Z');
  assert.match(result.prompts[0].text, /friday, jan 1 at 3pm/);
  const la = await run(messages, [], { now: at, timeZone: 'America/Los_Angeles' });
  assert.equal(la.plans[0].startsAt, '2027-01-01T23:00:00.000Z');
});

test('changing a time invalidates old replies immediately and reuses the calendar identity', async () => {
  const plan = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  const change = message('c', 'friend', 'Can we do Saturday at 4 instead?');
  const pending = await run([...history, change], [plan]);
  assert.equal(pending.plans[0].status, 'approving');
  assert.equal(pending.plans[0].reminderAt, null);
  assert.deepEqual(pending.plans[0].yes, []);
  const revised = await run([...history, change, message('d', 'owner', 'ok')], pending.plans);
  assert.equal(revised.prompts.length, 1);
  assert.equal(revised.plans.length, 1);
  assert.equal(revised.plans[0].id, plan.id);
  assert.ok(revised.plans[0].revision > pending.plans[0].revision);
  assert.equal(revised.plans[0].startsAt, '2027-01-09T23:00:00.000Z');
  assert.equal(revised.plans[0].status, 'confirming');
  assert.deepEqual(revised.plans[0].yes, []);
  assert.equal(revised.plans[0].promptId, undefined);
});

test('cancellation, decline and chat opt-out', async () => {
  const plan = await firstPrompt();
  for (const [text, status] of [
    ['cancel it', 'cancelled'],
    ['Nope', 'declined'],
  ]) {
    const { plans } = await run([message('c', 'friend', text)], [plan]);
    assert.equal(plans[0].status, status);
    assert.equal(plans[0].reminderAt, null);
  }
  assert.equal((await run([message('c', 'friend', 'Stop reminders')], [plan])).mute, true);
  assert.equal((await run([message('c', 'friend', 'Stop by at 5')], [plan])).mute, undefined);
});

test('a participant can explicitly cancel a confirmed or reconfirmed plan in chat', async () => {
  const base = await firstPrompt();
  for (const status of ['confirmed', 'reconfirmed'] as const) {
    const plan = { ...base, status, yes: ['owner', 'friend'] };
    for (const text of [
      '/cancel',
      '/cancel Lunch',
      'cancel',
      'Cancel lunch!',
      'Cancel Friday lunch',
      'Please cancel our lunch',
      'Let’s cancel it',
      'Lunch is cancelled',
      'Lunch canceled',
      'Plans are off',
      'Plans off',
      'Call it off',
      'Friday lunch is off',
    ]) {
      const event = message('cancel', 'friend', text);
      const result = await run([event], [plan]);
      const [cancelled] = result.plans;
      assert.equal(cancelled.status, 'cancelled', text);
      assert.equal(cancelled.reminderAt, null, text);
      assert.equal(cancelled.revision, plan.revision + 1, text);
      assert.equal(cancelled.promptId, undefined);
      assert.deepEqual(cancelled.yes, []);
      assert.equal(result.prompts.length, 1);
      assert.match(result.prompts[0].text, /lunch is cancelled/);
      assert.equal(result.mute, undefined);
      const quiet = { ...result, prompts: [] };
      assert.deepEqual(await run([event], result.plans), quiet, 'replay must be idempotent');
      const ack = message('ack', 'owner', 'okay');
      assert.deepEqual(await run([event, ack], result.plans), quiet, 'acknowledgment cannot revive a plan');
    }
  }
});

test('confirmed participants can withdraw explicitly, or answer no directly to the prompt', async () => {
  const plan = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  for (const text of [
    "can't make it anymore",
    'Sorry, I can’t make it',
    'I can no longer make it',
    'I’m out',
    'I won’t be able to make lunch',
    'Count me out',
    'I can’t come anymore',
  ]) {
    const {
      plans: [withdrawn],
    } = await run([message('decline', 'friend', text)], [plan]);
    assert.equal(withdrawn.status, 'declined', text);
    assert.equal(withdrawn.reminderAt, null);
    assert.deepEqual(withdrawn.yes, []);
  }
  const answer = message('answer', 'friend', 'no', plan.promptId);
  assert.equal((await run([answer], [plan])).plans[0].status, 'declined');
  assert.deepEqual((await run([{ ...answer, replyTo: undefined }], [plan])).plans, [plan]);
});

test('unrelated cancellations, negation, chatter and questions never cancel an active lunch', async () => {
  const plan = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  for (const text of [
    'Cancel?',
    'Should we cancel lunch?',
    'can we cancel lunch',
    'Are plans off?',
    'Maybe cancel',
    'I might need to cancel',
    'I don’t want to cancel',
    'Please don’t cancel lunch',
    'Can’t cancel',
    'Never mind',
    'Forget it',
    'Something came up',
    'He can’t make it anymore',
    'I cancelled my flight',
    'Cancel my subscription',
    'Cancel lunch delivery',
    '/cancel dinner',
    'Cancel Saturday lunch',
    'Should we cancel Friday lunch instead?',
    'Actually I cancelled a 4pm flight',
    'I can’t make it to work',
    'If you can’t make it, let me know',
    'I can’t make it?',
    'Do not move it',
    'We should change the subject',
    'I need to reschedule my appointment',
    'I need to reschedule my appointment Friday at 3pm',
  ]) {
    const result = await run([message('chatter', 'friend', text)], [plan]);
    assert.deepEqual(result.plans, [plan], text);
    assert.deepEqual(result.prompts, []);
    assert.equal(result.mute, undefined);
  }
  const outsider = message('outsider', 'bystander', '/cancel Lunch');
  assert.deepEqual((await run([outsider], [plan], { group: true })).plans, [plan]);
});

test('multiple plans require an unambiguous title or a matching quoted prompt to cancel', async () => {
  const lunch = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  const dinner = {
    ...lunch,
    id: 'dinner',
    title: 'Dinner',
    promptId: 'p2',
    receiptId: 'r2',
    evidence: ['x', 'y'],
    startsAt: '2027-01-09T03:00:00Z',
  };
  const plans = [lunch, dinner];
  for (const text of ['/cancel', 'cancel', 'plans are off', 'I can’t make it', '/cancel lunch and dinner']) {
    assert.deepEqual((await run([message('cancel', 'owner', text)], plans)).plans, plans, text);
  }
  const named = await run([message('cancel', 'owner', '/cancel Lunch')], plans);
  assert.equal(named.plans[0].status, 'cancelled');
  assert.deepEqual(named.plans[1], dinner);
  const quoted = await run([message('cancel', 'friend', 'cancel', 'p2')], plans);
  assert.deepEqual(quoted.plans[0], lunch);
  assert.equal(quoted.plans[1].status, 'cancelled');
  const receipt = await run([message('cancel', 'owner', '/cancel', 'r2')], plans);
  assert.deepEqual(receipt.plans[0], lunch);
  assert.equal(receipt.plans[1].status, 'cancelled');
  for (const id of ['p2', 'unrelated']) {
    assert.deepEqual((await run([message('cancel', 'owner', '/cancel lunch', id)], plans)).plans, plans);
  }
  const twoLunches = [lunch, { ...dinner, title: 'Lunch' }];
  assert.deepEqual((await run([message('cancel', 'owner', '/cancel Lunch')], twoLunches)).plans, twoLunches);
});

test('affirmative text and heart messages never replace or add evidence in any round', async () => {
  const base = await firstPrompt();
  for (const status of ['confirming', 'confirmed', 'checking', 'reconfirmed'] as const) {
    const done = status === 'confirmed' || status === 'reconfirmed';
    const voters = done ? ['owner', 'friend'] : ['friend'];
    const plan = { ...base, status, yes: voters, reactionYes: voters, receiptId: 'receipt' };
    for (const sender of ['owner', 'friend'])
      for (const text of ['yes', 'yea', 'sure', 'heart', '❤️', '❤', '✅'])
        for (const replyTo of [undefined, 'p1', 'receipt', 'old-prompt']) {
          const typed = message('typed', sender, text, replyTo);
          assert.deepEqual(await run([typed], [plan]), { plans: [plan], prompts: [] });
        }
    const cancelled = await run([message('cancel', 'owner', '/cancel', 'receipt')], [plan]);
    assert.equal(cancelled.plans[0].reactionYes, undefined);
    assert.equal(cancelled.plans[0].reminderAt, null);
  }
});

test('group waits for organizer and locks participants when the prompt is sent', async () => {
  const discussion = [{ ...invitation, senderId: 'other' }, agreement];
  assert.equal((await run(discussion, [], { group: true })).prompts.length, 0);
  const once = await run([...discussion, message('c', 'owner', 'yes')], [], { group: true });
  assert.deepEqual(once.plans[0].participants, ['other', 'friend', 'owner']);
  assert.equal(once.prompts[0].text, (await run(history)).prompts[0].text);
  const sent = await firstPrompt(true);
  const join = await run([message('d', 'joiner', 'count me in', 'p1')], [sent], {
    group: true,
  });
  assert.deepEqual(join.plans, [sent]);
});

test('ambiguous yes does not confirm multiple pending plans or unrelated questions', async () => {
  const plan = await firstPrompt();
  const other = { ...plan, title: 'Dinner', id: 'second', promptId: 'p2', startsAt: '2027-01-09T03:00:00Z' };
  const yes = message('c', 'friend', 'Yes');
  assert.deepEqual((await run([yes], [plan, other])).plans, [plan, other]);
  assert.deepEqual((await run([message('q', 'other', 'Are you home?'), yes], [plan])).plans, [plan]);
  const direct = await run([{ ...yes, replyTo: 'p2' }], [plan, other]);
  assert.deepEqual(direct.plans, [plan, other]);
});

test('backfill only creates private suggestions even if chat continued', async () => {
  const caught = await run([...history, message('c', 'friend', 'See you later')], [], { backfill: true });
  assert.equal(caught.plans.length, 1);
  assert.equal(caught.plans[0].status, 'suggested');
  assert.deepEqual(caught.prompts, []);
  const expired = await run(history, [], { backfill: true, now: '2027-01-15T19:00:00Z' });
  assert.equal(expired.plans.length, 0);
});

test('AI only sees minimal relevant words, cannot initiate action and fails closed', async () => {
  const input = {
    ...defaults,
    history: [
      { ...invitation, text: 'Alex @secret, wanna grab lunch Friday at 3pm, 123 Main Street?' },
      agreement,
    ],
  };
  const calls: string[] = [];
  const denied = await evaluate(input, async (redacted) => {
    calls.push(JSON.stringify(redacted));
    return false;
  });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0], /owner|friend|Alex|secret|3pm|123|main|street/i);
  assert.deepEqual(denied.prompts, []);
  assert.equal(
    (
      await evaluate(input, async () => {
        throw new Error('offline');
      })
    ).prompts.length,
    0,
  );
  const unrelated = await evaluate({ ...defaults, history: [message('id', 'owner', 'hello')] }, async () => {
    calls.push('extra');
    return true;
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(unrelated.prompts, []);
});

test('split invitation keeps evidence but never persists the underlying text', async () => {
  const [one, two] = [message('m1', 'owner', 'Want to grab lunch Friday?'), message('m2', 'owner', 'at 3?')];
  const result = await run([one, two, agreement]);
  assert.equal(result.prompts.length, 1);
  assert.deepEqual(result.plans[0].evidence, ['m1', 'm2', agreement.id]);
  assert.doesNotMatch(JSON.stringify(result.plans), /grab lunch/);
  const delayed = { ...two, at: '2027-01-04T19:00:00Z' };
  assert.deepEqual((await run([one, delayed, { ...agreement, at: delayed.at }])).plans, []);
});

test('group accepts before prompt count as participants, and one person can withdraw', async () => {
  const first = await run(history, [], { group: true });
  const joined = await run([...history, message('c', 'other', 'sure')], first.plans, { group: true });
  assert.deepEqual(joined.plans[0].participants, ['owner', 'friend', 'other']);
  assert.deepEqual(joined.plans[0].yes, []);
  assert.deepEqual(joined.prompts, []);
  const declined = await run(
    [message('d', 'other', 'I can’t make it')],
    [{ ...joined.plans[0], promptId: 'prompt', yes: ['owner', 'friend'] }],
    { group: true },
  );
  assert.deepEqual(declined.plans[0].participants, ['owner', 'friend']);
  assert.equal(declined.plans[0].status, 'confirmed');
});

test('unrelated no, old stop or accepted cancellation cannot trigger an action', async () => {
  const confirmed = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  const no = message('no', 'friend', 'no');
  const unrelated = await run([message('q', 'owner', 'Need a ride?'), no], [confirmed]);
  assert.deepEqual(unrelated.plans, [confirmed]);
  const old = await run([...history, message('stop', 'friend', 'Stop!')], [], { backfill: true });
  assert.equal(old.mute, undefined);
  const cancel = message('c', 'owner', 'Cancel Friday lunch');
  const after = await run([cancel], [confirmed]);
  assert.equal(after.plans[0].status, 'cancelled');
  const acknowledged = await run([cancel, message('d', 'friend', 'okay')], after.plans);
  assert.deepEqual(acknowledged.prompts, []);
});

test('unresolved dates, unrelated questions and conditionals stay silent', async () => {
  for (const text of [
    'Lunch 2/3 at 3 pm?',
    'Lunch Friday at 3pm on the 15th?',
    'Are they getting lunch Friday at 3pm?',
    'Lunch next week at 3pm?',
    'I have lunch Friday at 3pm, can you send the address?',
    'Dinner tomorrow night?',
  ]) {
    assert.equal((await run([{ ...invitation, text }, agreement])).plans.length, 0, text);
  }
});

test('nonstandard positive language requires model agreement and never counts as a fresh yes', async () => {
  const casual = message('c', 'friend', 'I’d really love to!');
  const input = { ...defaults, history: [invitation, casual] };
  assert.equal((await evaluate(input)).prompts.length, 0);
  assert.equal((await evaluate(input, async () => false)).prompts.length, 0);
  const accepted = await evaluate(input, async () => true);
  assert.equal(accepted.prompts.length, 1);
  const prompted = await evaluate(
    { ...defaults, plans: [await firstPrompt()], history: [casual] },
    async () => true,
  );
  assert.deepEqual(prompted.plans[0].yes, []);
});

test('a withdrawal before the first send suppresses the pending prompt', async () => {
  const waiting = await run(history);
  const changed = await run([...history, message('c', 'friend', 'No!')], waiting.plans);
  assert.equal(changed.plans[0].status, 'declined');
  assert.equal(changed.plans[0].reminderAt, null);
  assert.deepEqual(changed.prompts, []);
});

test('short yea initiates the pilot example but never confirms a round', async () => {
  const source = message('question', 'owner', 'Lunch friday at 3pm?');
  const reply = message('reply', 'friend', 'yea');
  const outcome = await run([source, reply]);
  assert.equal(outcome.prompts.length, 1);
  assert.equal(outcome.plans[0].startsAt, '2027-01-08T22:00:00.000Z');
  for (const response of ['yea', 'yeaa', 'Yea!', 'yea i’m down']) {
    const responseMessage = message('user-yes', 'owner', response);
    const answer = await run(
      [responseMessage],
      [{ ...outcome.plans[0], promptId: 'confirm', promptAt: now }],
    );
    assert.deepEqual(answer.plans[0].yes, []);
    assert.equal((await run([source, { ...reply, text: response }])).prompts.length, 1);
  }
  for (const reply of ['yea maybe', 'yea?', 'yea if I can', 'year']) {
    assert.equal((await run([source, message('tentative', 'friend', reply)])).prompts.length, 0);
  }
});

test('short invitations retain an exact date and time across punctuation and up to three bubbles', async () => {
  for (const [question, reply, expected] of [
    [['hey, lunch Fri, 3?'], 'yea!', '2027-01-08T22:00'],
    [['lunch?', 'fri.', '@3?'], 'im so down 👍', '2027-01-08T22:00'],
    [['Friday?', 'lunch at 3?'], 'ok bet', '2027-01-08T22:00'],
    [['U free Friday?', 'Lunch @ 3:30p?'], 'sure thing', '2027-01-08T22:30'],
    [['Lunch tmr, 3?'], 'for sure!', '2027-01-05T22:00'],
    [['Dinner 7p Friday?'], 'absolutely', '2027-01-09T02:00'],
    [['Dinner?', 'tomorrow?', '7:30 p.m.?'], 'count me in', '2027-01-06T02:30'],
    [['Coffee?', 'tmrw at noon?'], 'yeah sounds good 👍🏼', '2027-01-05T19:00'],
    [['Does breakfast Friday at 8am work for you?'], 'yeah!', '2027-01-08T15:00'],
    [['Tennis Friday at 15:45?'], 'I’m up for it', '2027-01-08T22:45'],
    [['Friday, Jan 8 lunch at 3?'], 'okay!', '2027-01-08T22:00'],
  ] as const) {
    const conversation = [
      ...question.map((part, index) => message('p' + index, 'owner', part)),
      message('r', 'friend', reply),
    ];
    const { plans, prompts } = await run(conversation);
    assert.equal(prompts.length, 1, question.join(' / '));
    assert.equal(plans[0].startsAt, expected + ':00.000Z');
    assert.deepEqual(plans[0].yes, []);
    assert.deepEqual(
      plans[0].evidence,
      conversation.map((m) => m.id),
    );
  }
});

test('differing dates, conflicting clocks, transport and work questions cannot prompt even with AI', async () => {
  const questions = [
    ['Lunch Friday Jan 9 at 3pm?'],
    ['Lunch tomorrow Friday at 3pm?'],
    ['Lunch Friday or Saturday at 3pm?'],
    ['Lunch Friday?', 'Saturday at 3?'],
    ['Lunch friday at 3pm or 4pm?'],
    ['Lunch friday about 3pm?'],
    ['Lunch Friday 3:3pm?'],
    ['Lunch Friday at 3pm-ish?'],
    ['Lunch Friday at ~3pm?'],
    ['Lunch Friday, 3 or 4?'],
    ['Dinner tonight at 7am?'],
    ['Coffee Friday morning at 3pm?'],
    ['Coffee Friday afternoon?'],
    ['Lunch friday at 3, can you send the address?'],
    ['Lunch Friday at 3pm, can I get a ride?'],
    ['Lunch Friday at 3, drive me home?'],
    ['Lunch Friday at 3pm, will you pick me up?'],
    ['Coffee Friday before my 3pm flight?'],
    ['Lunch Friday?', 'Bus leaves at 3?'],
    ['Lunch Friday?', 'Can you work at 3pm?'],
    ['Can you cover my lunch shift Friday at 3?'],
    ['Lunch break Friday at 3?'],
    ['Is lunch delivered on Friday at 3pm?'],
    ['Can you order lunch Friday for 3pm?'],
    ['Is she going to lunch Friday at 3pm?'],
    ['I’ve got lunch Friday at 3pm'],
    ['Lunch Friday?', 'Where should we go?', '3pm?'],
    ['Lunch Friday?', 'maybe at 3?'],
  ];
  const calls: string[] = [];
  for (const question of questions) {
    const history = [...question.map((part, i) => message(String(i), 'owner', part)), agreement];
    const result = await evaluate({ ...defaults, history }, async () => {
      calls.push(question.join(' / '));
      return true;
    });
    assert.deepEqual(result.plans, [], question.join(' / '));
  }
  assert.deepEqual(calls, []);
});

test('unrelated transport or work changes leave lunch alone and direct cancellations still work', async () => {
  const plan = { ...(await firstPrompt()), status: 'confirmed' as const, yes: ['owner', 'friend'] };
  for (const text of [
    'How about my flight Saturday at 4pm instead?',
    'Can we do the work shift at 7pm instead?',
    'How about picking me up Friday at 3pm?',
    'Move my bus to 3pm instead',
    "I can't make it on Saturday",
    'Cancel my ride Friday',
  ]) {
    assert.deepEqual((await run([message('chatter', 'friend', text)], [plan])).plans, [plan], text);
  }
  for (const [text, status] of [
    ['Let’s call it off', 'cancelled'],
    ['Sorry, I can’t make it on Friday 😭', 'declined'],
  ]) {
    const {
      plans: [after],
    } = await run([message('withdrawal', 'friend', text)], [plan]);
    assert.equal(after.status, status);
    assert.equal(after.reminderAt, null);
  }
});
