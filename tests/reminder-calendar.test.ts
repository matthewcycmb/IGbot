import assert from 'node:assert/strict';
import test from 'node:test';
import { createReminderCalendar } from '../src/calendar';
import { reminderRequest, isChatReminderCancellation } from '../src/server/chat-reminders';
import type { Thread } from '../src/server/db';
import { calendarLink } from '../src/server/reminder-calendar';

const at = '2027-03-10T20:00:00.143Z';
const request = (text: string, group = false, called = true) =>
  reminderRequest([{ id: 'src', senderId: 'peer', at, text }], 'igbot', 'UTC', group, called, undefined);

test('one opt-in calendar alert uses UTC, a stable opaque UID and safe UTF-8 lines', () => {
  const task = '🎾'.repeat(42) + ', lunch; train\r\nATTENDEE:mailto:guest@example.com';
  const due = new Date('2027-03-10T22:00:00Z');
  const first = createReminderCalendar('chat-secret', task, due, new Date(at));
  const second = createReminderCalendar('chat-secret', task, due, new Date(Date.parse(at) + 60000));
  assert.ok(first.endsWith('END:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'));
  for (const line of first.split('\r\n')) {
    assert(Buffer.byteLength(line) <= 75);
    assert.equal(Buffer.from(line).toString(), line);
  }
  const uid = first.match(/^UID:.+$/m)?.[0];
  assert(uid && second.includes(uid));
  assert.doesNotMatch(first, /^ATTENDEE:|chat-secret|METHOD:REQUEST|ORGANIZER/m);
  assert.match(first, /DTSTART:20270310T220000Z\r\n/);
  assert.match(first, /CLASS:PRIVATE/);
  assert.match(first, /TRIGGER:PT0S/);
  assert.equal(first.match(/BEGIN:VALARM/g)?.length, 1);
  assert(
    first.replace(/\r\n /g, '').includes('SUMMARY:' + '🎾'.repeat(42) + '\\, lunch\\; train\\nATTENDEE:'),
  );
});

test('the task itself can reference calendars without authorizing a link', () => {
  for (const input of [
    'remind me in 30 minutes to check my calendar',
    'remind me in 30 minutes to add it to my calendar',
    'remind me in 30 minutes to stretch, do not add to calendar',
  ])
    assert.equal(request(input)?.calendar, false);
  assert.equal(request('add to calendar', true, false), undefined);
  const group = request('remind me tmr at 9am to stretch, add to calendar', true);
  assert.equal(group?.calendar, true);
  const text = calendarLink(
    { is_group: true } as Thread,
    { text: 'private', requester: 'peer', sourceAt: at, quoteId: 'src' },
    'src',
    new Date(Date.parse(at) + 10000),
    at,
  );
  assert.match(text, /DM me/);
  assert.doesNotMatch(text, /https:|reminder#/);
});

test('cancel aliases stay explicit', () => {
  for (const command of [
    'cancel this reminder',
    'cancel my reminder please',
    '/remove that reminder, please!',
  ])
    assert(isChatReminderCancellation(command));
  for (const command of [
    'do not cancel my reminder',
    'cancel this reminder or change it',
    'cancel my reminders',
  ])
    assert(!isChatReminderCancellation(command));
});

test('a yes only accepts a recent trusted private reminder question', () => {
  const offer = {
    id: 'offer',
    senderId: 'owner',
    text: 'Want a calendar alert and an email reminder?',
    at,
    replyTo: 'src',
    reminderOffer: 'both' as const,
  };
  const reply = { id: 'answer', senderId: 'peer', at, text: 'yes' };
  const args = ['igbot', 'UTC', false, true, undefined] as const;
  assert.equal(reminderRequest([offer, reply], ...args)?.offerId, 'src');
  assert.equal(
    reminderRequest([{ ...offer, reminderOffer: 'calendar' }, reply], ...args)?.action.kind,
    'calendar',
  );
  assert.equal(reminderRequest([{ ...offer, reminderOffer: 'email' }, reply], ...args)?.action.kind, 'email');
  assert.equal(reminderRequest([offer, reply], 'igbot', 'UTC', true, true, undefined), undefined);
  assert.equal(reminderRequest([{ ...offer, reminderOffer: undefined }, reply], ...args), undefined);
  assert.equal(reminderRequest([{ ...offer, senderId: 'peer' }, reply], ...args), undefined);
  assert.equal(
    reminderRequest([offer, { ...reply, at: new Date(Date.parse(at) + 300000).toISOString() }], ...args),
    undefined,
  );
  assert.equal(reminderRequest([offer, { ...reply, voiceKey: 'voice' }], ...args), undefined);
  assert.equal(reminderRequest([offer, { ...reply, text: 'yes but not email' }], ...args), undefined);
  assert.equal(reminderRequest([offer, { ...reply, replyTo: 'other' }], ...args), undefined);
  assert.equal(
    reminderRequest([offer, { ...reply, id: 'other', text: 'what about dinner?' }, reply], ...args),
    undefined,
  );
});
