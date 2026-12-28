import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalendar, type CalendarEntry } from '../src/calendar';

const now = new Date('2027-03-10T20:00:00.143Z');
const plan: CalendarEntry = {
  id: 'secret-plan-id',
  revision: 1,
  title: 'Lunch 🍜',
  startsAt: '2027-03-14T22:00:00Z',
  reminderAt: '2027-03-13T23:00:00Z',
  status: 'confirmed',
  checkInText: "Still good for lunch tomorrow at 3 pm? — Matt's assistant",
};

function unfold(feed: string) {
  return feed.replace(/\r\n /g, '');
}

test('subscription uses the supplied reminder across a 23-hour day', () => {
  const feed = unfold(createCalendar([plan], now));
  assert.ok(feed.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(feed.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n'));
  assert.ok(feed.includes('CLASS:PRIVATE\r\n'));
  assert.ok(feed.includes('DTSTAMP:20270310T200000Z\r\n'));
  assert.ok(feed.includes('DTSTART:20270314T220000Z\r\n'));
  assert.ok(feed.includes('DTEND:20270314T230000Z\r\n'));
  assert.ok(feed.includes('TRIGGER;VALUE=DATE-TIME:20270313T230000Z\r\n'));
  assert.ok(feed.includes(plan.checkInText));
  assert.ok(!feed.includes(plan.id));
  assert.doesNotMatch(feed, /ATTENDEE|ORGANIZER|METHOD:REQUEST/);
});

test('rescheduling and cancelling replace the same item without stale alarms', () => {
  const moved = {
    ...plan,
    revision: 2,
    startsAt: '2027-03-15T22:00:00Z',
    reminderAt: '2027-03-14T22:00:00Z',
  };
  const original = createCalendar([plan], now);
  const updated = createCalendar([moved], now);
  const cancelled = createCalendar([{ ...moved, revision: 3, status: 'cancelled' }], now);
  const uid = original.match(/^UID:.+$/m)?.[0];
  assert.ok(uid && updated.includes(uid) && cancelled.includes(uid));
  assert.ok(updated.includes('SEQUENCE:2\r\n'));
  assert.ok(updated.includes('TRIGGER;VALUE=DATE-TIME:20270314T220000Z'));
  assert.ok(cancelled.includes('SEQUENCE:3\r\n'));
  assert.ok(cancelled.includes('STATUS:CANCELLED\r\n'));
  assert.doesNotMatch(cancelled, /Lunch|Matt|VALARM/);
});

test('failed check-ins retain a usable draft, while finished and short-notice plans stay quiet', () => {
  const blocked = unfold(createCalendar([{ ...plan, status: 'unavailable' }], now));
  assert.ok(blocked.includes('BEGIN:VALARM') && blocked.includes(plan.checkInText));
  const quiet = createCalendar(
    [
      { ...plan, id: 'short-notice', reminderAt: null },
      { ...plan, status: 'reconfirmed' },
    ],
    now,
  );
  assert.equal(quiet.match(/BEGIN:VEVENT/g)?.length, 2);
  assert.doesNotMatch(quiet, /VALARM|Matt/);
  assert.doesNotMatch(createCalendar([plan], new Date(plan.startsAt)), /VALARM/);
});

test('folds UTF-8 without splitting a character and escapes injected calendar lines', () => {
  const emoji = '🥟'.repeat(40);
  const title = emoji + ', sushi; ramen\\tea\r\nATTENDEE:mailto:test@example.com';
  const feed = createCalendar([{ ...plan, title }], now);
  for (const line of feed.split('\r\n')) {
    assert.ok(Buffer.byteLength(line) <= 75);
    assert.equal(Buffer.from(line).toString(), line);
  }
  assert.doesNotMatch(feed, /^ATTENDEE:/m);
  assert.ok(
    unfold(feed).includes(
      'SUMMARY:' + emoji + '\\, sushi\\; ramen\\\\tea\\nATTENDEE:mailto:test@example.com',
    ),
  );
});
