import { strict as assert } from 'node:assert';
import test from 'node:test';
import { workRequest } from '../src/server/work-request';

// Monday, 11am in Vancouver. Exercise the app's zone even on a UTC test host.
const now = '2027-01-04T18:00:00Z';
function preview(text: string, at = now) {
  const result = workRequest(text, at);
  assert(result && typeof result !== 'string', text + ' did not produce a reviewable preview');
  return result;
}
function clarify(text: string, pattern?: RegExp) {
  const result = workRequest(text, now);
  assert(typeof result === 'string', text + ' should ask for clarification or decline');
  if (pattern) assert.match(result, pattern);
}

test('explicit task requests prepare the exact title without claiming a Google write', () => {
  for (const text of [
    'create a Google task to get ice',
    'add get ice to my Google Tasks',
    '/gtask get ice',
    'could you please add to Google Tasks: get ice',
    'make a Google task to get ice pls',
  ]) {
    const item = preview(text);
    assert.deepEqual(item.tool, { kind: 'task', title: 'get ice' });
    assert.equal(item.summary, 'get ice');
    assert.match(item.handoff, /isn’t linked/);
  }
  for (const text of [
    '/gtask',
    '/gtask ?',
    'add a Google task to',
    'add a task to Google Tasks',
    '/gtask that',
    '/gtask ' + 'a'.repeat(151),
  ])
    clarify(text, /what should/);
});

test('Gmail prepares text for review, omits recipients, and encodes subject and body independently', () => {
  const mail = preview('/email Subject: Ice & cups | We’ll bring cups & plates + napkins!');
  assert.deepEqual(mail.tool, {
    kind: 'email',
    to: '',
    subject: 'Ice & cups',
    body: 'We’ll bring cups & plates + napkins!',
  });
  const url = new URL(mail.handoff.split('\n').at(-1)!);
  assert.equal(url.origin, 'https://mail.google.com');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    view: 'cm',
    fs: '1',
    su: 'Ice & cups',
    body: 'We’ll bring cups & plates + napkins!',
  });
  assert.deepEqual(preview('draft an email saying don’t worry about dinner').tool, {
    kind: 'email',
    to: '',
    subject: 'Quick note',
    body: 'don’t worry about dinner',
  });
  assert.equal(preview('write me an email Friday | bring ice').summary, 'Friday\nbring ice');
  for (const text of [
    'draft an email',
    'draft an email saying',
    '/email Friday |',
    '/email | see you',
    '/email a | b | c',
    'draft an email to Sam',
    '/email to Sam | hi',
    '/email ' + 'a'.repeat(91) + ' | hey',
  ])
    clarify(text, /what should it say/);
});

test('a Vancouver appointment and the Google handoff agree on wall time, date, duration and title', () => {
  const cal = preview('can you add dinner Friday at 7pm for 45 minutes to my calendar?');
  assert.deepEqual(cal.tool, {
    kind: 'calendar',
    title: 'dinner',
    startsAt: '2027-01-09T02:00:00Z',
    durationMinutes: 45,
    timeZone: 'America/Vancouver',
  });
  assert.match(cal.summary, /dinner.*2027-01-08 19:00 Vancouver.*45 min/);
  const url = new URL(cal.handoff.split('\n').at(-1)!);
  assert.equal(url.origin, 'https://calendar.google.com');
  assert.equal(url.searchParams.get('dates'), '20270109T020000Z/20270109T024500Z');
  assert.equal(url.searchParams.get('text'), 'dinner');
  assert.equal(url.searchParams.get('stz'), 'America/Vancouver');
  assert.equal(url.searchParams.get('etz'), 'America/Vancouver');
  assert.equal(url.searchParams.has('add'), false);
});

test('dates use Vancouver’s clock across UTC midnight and distinguish today from next week', () => {
  const cases = [
    ['create an appointment for haircut tomorrow at noon', '2027-01-05 12:00', 60],
    ['add an event for brunch Monday at 1pm to my calendar', '2027-01-04 13:00', 60],
    ['/calendar swim next Monday at 1pm', '2027-01-11 13:00', 60],
    ['/calendar swim 2027-08-08 19:30 for 2 hrs', '2027-08-08 19:30', 120],
    ['add to my Google Calendar breakfast 2028-02-29 at 9am', '2028-02-29 09:00', 60],
    ['schedule an event for yoga tomorrow at 7am Vancouver time', '2027-01-05 07:00', 60],
  ] as const;
  for (const [text, local, minutes] of cases) {
    const result = preview(text);
    assert(result.summary.includes(local + ' Vancouver · ' + minutes + ' min'), result.summary);
    assert.equal(result.tool.kind, 'calendar');
    assert.doesNotMatch(result.summary, /^an event|^an appointment/);
  }
  assert.match(
    preview('/calendar lunch tomorrow at noon', '2027-01-05T05:00:00Z').summary,
    /2027-01-05 12:00/,
  );
});

test('past times, conflicting weekdays, numeric ambiguities, other zones and missing event details abstain', () => {
  for (const text of [
    'today at 10am',
    'last Friday at 7pm',
    'yesterday at 1pm',
    'this Monday at 9am',
    '2026-01-01 at noon',
  ])
    clarify('/calendar lunch ' + text, /passed/);
  for (const text of [
    'sushi Friday',
    'sushi 7pm',
    'sushi Friday at 7',
    'Friday at 7pm',
    'it tomorrow at noon',
    'lunch 2/3 at 7pm',
    'lunch 01-05-2027 at 7pm',
    'lunch February 29 2027 at noon',
    'lunch Thursday, January 8, 2027 at noon',
    'lunch tomorrow at 7pm or 8pm',
    'lunch tomorrow at 7pm for 0 min',
    'lunch tomorrow at 7pm for 25 hours',
    'sushi Friday at 7pm for 1 hour and 30 minutes',
    'lunch tomorrow at 7pm EST',
    'lunch tomorrow at 7pm New York time',
    'lunch tomorrow at 7pm Europe/London',
    'lunch tomorrow at 7pm and invite everyone',
    'lunch every Friday at noon',
  ])
    clarify('/calendar ' + text);
});

test('private read, send and sensitive data requests never turn into connected writes or links', () => {
  for (const text of [
    'show my Gmail inbox',
    'can you read my emails?',
    'check my calendar',
    'look through my schedule',
  ])
    clarify(text, /can’t read/);
  for (const text of ['send an email', 'forward my mail', 'reply to my email']) clarify(text, /review/);
  for (const text of [
    '/email hello@example.test | hi',
    'draft an email to @Sam',
    '/email hi\nBCC: someone',
    '/gtask send 604-555-0123',
    '/calendar meeting Friday at 7pm https://example.org',
    '/gtask my api key is fake',
    '/email password 1234',
    '/email Hi\u202Ebody',
  ])
    clarify(text, /leave out/);
});

test('no connected draft for negation, accidental prefixes, multiple actions or reported speech', () => {
  for (const text of [
    'don’t add lunch tomorrow at noon to my calendar',
    'do not write an email',
    'never create a Google task',
    'would you not schedule an appointment tomorrow at 7pm',
    'she said “draft an email saying hello”',
    'what is a Google task?',
    'add a task to bring ice',
    '/calendarfoo lunch Friday at 7pm',
    'add eventually dinner Friday at 7pm',
    '/email-extra hi',
    '/gtask-unknown get ice',
  ])
    assert.equal(workRequest(text, now), undefined, text);
  for (const text of [
    '/calendar lunch Friday at 7pm, actually don’t',
    '/gtask milk, never mind',
    'draft an email saying hi and send it',
    'create a Google task to buy milk and send an email',
  ])
    clarify(text);
});
