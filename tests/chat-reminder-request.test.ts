import assert from 'node:assert/strict';
import test from 'node:test';
import { completeReminderTime, parseChatReminder } from '../src/server/chat-reminder-request';

const at = '2026-12-28T06:05:19.200Z';
const zone = 'America/Vancouver';
const read = (s: string, group = true) => parseChatReminder(s, at, zone, group);

test('relative days keep the local clock time, including across daylight saving changes', () => {
  for (const phrase of ['in 3 days', 'in three days', '3 days from now']) {
    assert.deepEqual(read('remind me ' + phrase + ' to stretch', false), {
      kind: 'schedule',
      target: 'me',
      cue: 'to',
      task: 'stretch',
      dueAt: '2026-12-31T06:05:19.200Z',
    });
  }
  const later = parseChatReminder(
    'remind me in 3 days to stretch',
    '2026-03-06T15:00:00.000Z',
    'America/New_York',
    false,
  );
  assert(later?.kind === 'schedule');
  assert.equal(later.dueAt, '2026-03-09T14:00:00.000Z');
  assert.equal(read('remind me on Friday to stretch', false)?.kind, 'ask');
});

test('a named reminder posts here tomorrow in Vancouver even when the UTC date differs', () => {
  for (const text of [
    'Remind ava tomorrow at 8am, send a message here',
    'remind Ava 8am tomorrow in this chat',
  ]) {
    assert.deepEqual(read(text), {
      kind: 'schedule',
      target: 'Ava',
      task: '',
      dueAt: '2026-12-28T15:00:00.000Z',
    });
  }
  assert.deepEqual(read('remind @ava to send app details friday at noon'), {
    kind: 'schedule',
    target: '@ava',
    cue: 'to',
    task: 'send app details',
    dueAt: '2027-01-01T19:00:00.000Z',
  });
});

test('an activity in the task does not turn a same-chat reminder into an RSVP', () => {
  const dueAt = '2026-12-28T15:00:00.000Z';
  const task = 'send prompt of soccer dashboard';
  assert.deepEqual(read('remind us tomorrow at 8am ' + task), {
    kind: 'schedule',
    target: 'us',
    task,
    dueAt,
  });
  assert.deepEqual(read('remind ava tomorrow at 8am ' + task), {
    kind: 'schedule',
    target: 'Ava',
    task,
    dueAt,
  });
  // The chat can resolve a repeated name from the previous turn. Without
  // context, the parser keeps the user's words and does not guess a name.
  assert.deepEqual(read('remind me ava tomorrow at 8am ' + task), {
    kind: 'schedule',
    target: 'me',
    task: 'ava ' + task,
    dueAt,
  });
  assert.deepEqual(read('remind me in 45 seconds ' + task, false), {
    kind: 'schedule',
    target: 'me',
    task,
    dueAt: '2026-12-28T06:06:04.200Z',
  });
  assert.deepEqual(read('remind me tmr at 8am bring the coffee filters', false), {
    kind: 'schedule',
    target: 'me',
    task: 'bring the coffee filters',
    dueAt,
  });
});

test('a personal reminder retains a place and an explicit task preposition', () => {
  for (const group of [true, false]) {
    const expected = {
      kind: 'schedule',
      target: 'me',
      task: 'lunch at metro',
      dueAt: '2026-12-28T16:00:00.000Z',
    };
    assert.deepEqual(read('remind me lunch at metro at 9am', group), expected);
    assert.deepEqual(read('remind me about lunch at metro at 9am', group), { ...expected, cue: 'about' });
    assert.deepEqual(read('remind me about lunch at metro tmr at 9am', group), { ...expected, cue: 'about' });
    assert.deepEqual(read('remind me tmr at 9am about lunch at metro', group), { ...expected, cue: 'about' });
  }
});

test('relative times retain seconds and measure from the Instagram message timestamp', () => {
  for (const [text, seconds] of [
    ['remind me in 30 seconds to stretch', 30],
    ['remind me to stretch in 30s', 30],
    ['can u remind me to stretch in 2min', 120],
    ['remind me in one minute to stretch', 60],
    ['set a reminder for me in an hour to stretch', 3600],
    ['ping me in 1 hour 30 minutes to stretch', 5400],
  ] as const)
    assert.deepEqual(
      read(text, false),
      {
        kind: 'schedule',
        target: 'me',
        cue: 'to',
        task: 'stretch',
        dueAt: new Date(Date.parse(at) + seconds * 1000).toISOString(),
      },
      text,
    );
  assert.deepEqual(read('remind us in 45 secs'), {
    kind: 'schedule',
    target: 'us',
    task: '',
    dueAt: '2026-12-28T06:06:04.200Z',
  });
});

test('a task can mention a meeting without becoming a meetup', () => {
  assert.deepEqual(read('remind ava to text me the app details tomorrow at 8am'), {
    kind: 'schedule',
    target: 'Ava',
    cue: 'to',
    task: 'text me the app details',
    dueAt: '2026-12-28T15:00:00.000Z',
  });
  assert.deepEqual(read('remind me tomorrow at 8am to join my meeting', false), {
    kind: 'schedule',
    target: 'me',
    cue: 'to',
    task: 'join my meeting',
    dueAt: '2026-12-28T15:00:00.000Z',
  });
  for (const text of [
    'remind me about dinner 2026-12-31T19:00',
    'remind me about sushi Friday at 7pm',
    'remind us 45 minutes before dinner Friday at 7pm',
    'remind us about sushi Friday at 7pm',
    'remind us about bowling Saturday at 7pm',
    'don’t remind me tomorrow at 3pm',
    'book a table for four',
    'remind me what we said',
  ])
    assert.equal(read(text), undefined, text);
});

test('ambiguous or invalid times, recurrence, private details and other destinations never auto-schedule', () => {
  for (const text of [
    'remind me tomorrow at 8',
    'remind me tonight',
    'remind me every day at noon',
    'remind me to stretch today at 5am',
    'remind me in 0 minutes',
    'remind me tomorrow at 7pm or 8pm',
    'remind me at 8am PST',
    'remind me february 30 at 9am',
    'remind me of my password at 8am',
    'remind ava tomorrow at 7pm privately',
    'remind ava tomorrow at 8am in Ava’s DM',
    'remind me via email at 8am',
    'remind me in another chat tomorrow at noon',
  ])
    assert.equal(read(text)?.kind, 'ask', text);
  assert.equal(read('remind ava in 10 minutes', false)?.kind, 'ask');
});

test('a time clarification preserves the original recipient, date and task, and ignores unrelated answers', () => {
  const complete = (s: string, a: string) => completeReminderTime(s, a, at, zone, true);
  for (const [text, answer] of [
    ['remind ava tomorrow at 8 to call mum', '8am'],
    ['remind ava tomorrow 8 to call mum', '8am'],
    ['remind ava to call mum tomorrow', '8am'],
    ['remind ava to call mum', 'tomorrow at 8am'],
  ])
    assert.deepEqual(
      complete(text, answer),
      { kind: 'schedule', target: 'Ava', cue: 'to', task: 'call mum', dueAt: '2026-12-28T15:00:00.000Z' },
      text,
    );
  for (const answer of ['no thanks', '8am for lunch', '8am and call my boss', 'tomorrow', '8'])
    assert.equal(complete('remind me to call mum', answer), undefined);
  assert.equal(complete('remind me at 5pm', '8am'), undefined);
});

test('a skipped or repeated local time is rejected while relative time remains exact', () => {
  for (const [at, text] of [
    ['2027-03-13T19:00Z', 'remind me tomorrow at 2:30am'],
    ['2027-11-06T19:00Z', 'remind me tomorrow at 1:30am'],
  ])
    assert.equal(parseChatReminder(text, at, 'America/New_York', false)?.kind, 'ask');
  assert.deepEqual(
    parseChatReminder('remind me in one hour', '2027-03-14T06:30Z', 'America/New_York', false),
    { kind: 'schedule', target: 'me', task: '', dueAt: '2027-03-14T07:30:00.000Z' },
  );
});
