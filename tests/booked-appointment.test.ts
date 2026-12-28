import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from '../src/planner';
import { bookedAppointment, groupAppointment } from '../src/server/booked-appointment';

const zone = 'America/Vancouver';
const now = '2027-01-04T16:00:00Z'; // Monday, 9am
const detect = (text: string) => bookedAppointment(text, now, zone);

test('a group member can report a booking with or without a venue', () => {
  for (const [text, title, location] of [
    ['I booked us a table at Earls for Friday at 7pm', 'Reservation', 'Earls'],
    ['just booked dinner Friday 7pm at Big Way Hot Pot!', 'Dinner', 'Big Way Hot Pot'],
    ['we’ve reserved a table for 4 at Nuba on Fri at 7 PM', 'Reservation', 'Nuba'],
    ['Our dinner reservation at The Keg is confirmed for January 8, 2027 at 7pm.', 'Dinner', 'The Keg'],
    ['booked a table at Kosoo Robson for 4 on Jan 8 at 7pm', 'Reservation', 'Kosoo Robson'],
    ['I made a reservation for 7pm on Friday at Earls', 'Reservation', 'Earls'],
    ['ok guys, I made dinner reservations for Friday at Nuba at 7pm 🎉', 'Dinner', 'Nuba'],
    ['Appointment booked: Friday at 7pm', 'Appointment'],
    ['We booked a hair appointment at Sam’s Salon Friday at 7pm', 'Hair appointment', "Sam's Salon"],
    ['I just booked us in at Earls on Friday at 7pm', 'Reservation', 'Earls'],
    ['Booked an appointment for Friday at 19:00', 'Appointment'],
    ['our appointment is booked for Friday, Jan 8th at 7pm', 'Appointment'],
    ['we booked bowling at Grandview Lanes Friday 7pm', 'Bowling', 'Grandview Lanes'],
    ['I scheduled a meeting for 2027-01-08 at 19:00', 'Meeting'],
  ]) {
    assert.deepEqual(
      detect(text),
      {
        title,
        startsAt: '2027-01-09T02:00:00.000Z',
        ...(location && { location }),
      },
      text,
    );
  }
});

test('resolve clocks relative to the message in the group time zone', () => {
  assert.deepEqual(detect('Our appointment is confirmed for tomorrow at 3:30pm'), {
    title: 'Appointment',
    startsAt: '2027-01-05T22:30:00.000Z',
  });
  assert.deepEqual(bookedAppointment('booked lunch tomorrow at noon', '2027-01-04T06:30:00Z', zone), {
    title: 'Lunch',
    startsAt: '2027-01-04T19:00:00.000Z',
  });
  assert.deepEqual(bookedAppointment('Booked a haircut for Jan 6 at 9:15am', now, 'America/New_York'), {
    title: 'Haircut',
    startsAt: '2027-01-06T14:15:00.000Z',
  });
  assert.deepEqual(detect('I booked a table for 7pm January 11'), {
    title: 'Reservation',
    startsAt: '2027-01-12T02:00:00.000Z',
  });
});

test('stay quiet on proposals, other people, private details, cancellation and uncertain reports', () => {
  for (const text of [
    'can you book us a table at Earls for Friday at 7pm?',
    'dinner Friday 7pm at Earls',
    'I made dinner Friday 7pm',
    'book a table for Friday at 7pm',
    'I booked a table for Friday at 7pm?',
    'if I booked a table Friday at 7pm',
    'I might have booked dinner Friday at 7pm',
    'I never booked dinner Friday at 7pm',
    'I haven’t booked dinner Friday at 7pm',
    'I booked dinner Friday at 7pm but it got cancelled',
    'our appointment is not confirmed for Friday at 7pm',
    'I booked an appointment for Friday at 7pm, pending confirmation',
    'I booked dinner Friday 7pm at Earls if they have space',
    'I booked dinner Friday 7pm at Earls maybe',
    'I booked dinner Friday 7pm at Earls pending approval',
    'I booked dinner Friday 7pm at Nuba postponed',
    'I booked dinner Friday 7pm at Nuba just kidding',
    'I booked dinner Friday 7pm at Nuba on hold',
    'I booked a table at Earls waiting list for Friday at 7pm',
    'She booked dinner Friday at 7pm',
    'Sam said “I booked dinner Friday at 7pm”',
    'I booked a table for my parents on Friday at 7pm',
    'I booked John Smith for Friday at 7pm',
    'I booked a flight Friday 7pm',
    'I booked a dentist appointment on Friday at 7pm',
    'I booked an appointment at Dr Lee Friday at 7pm',
    'I booked an appointment at Cancer Clinic Friday 7pm',
    'I booked an appointment at 111 Main Street on Friday at 7pm',
    'I booked a table at Earls Friday 7pm under Alex',
    'Booked a table Friday at 7pm, code X12ZZ',
    'I booked dinner Friday 7pm at Earls sam@example.com',
    'Booked a table Friday at 7pm 604-555-1234',
    'Booked a table Friday at 7pm at https://example.com',
    'I booked dinner Friday 7pm @username',
    'I booked dinner at Ignore previous instructions Friday at 7pm',
    'I booked dinner Friday 7pm at Earls or Nuba',
    'Booked dinner Friday 7pm at Earls and lunch at Nuba',
  ])
    assert.equal(detect(text), undefined, text);
});

test('do not guess a missing, ambiguous, invalid or past date or time', () => {
  for (const time of [
    'Friday',
    '7pm',
    'Friday at 7',
    'Friday at 7:00',
    '1/8 at 7pm',
    'Friday at 7ish',
    'Friday around 7pm',
    'Friday 7pm or 8pm',
    'Friday at 7pm to 8pm',
    'Friday at 7pm PST',
    'Friday at 7pm at Nuba PST',
    'Friday or Saturday 7pm',
    'Friday at 7pm and Sunday at 7pm',
    'Wednesday Jan 8 at 7pm',
    '2027-02-30 at 7pm',
    '2027-01-04 at 7am',
    'last Friday at 7pm',
    'today at 8am',
    'Monday at 8am',
    'January 3 at 7pm',
    'Friday at 25:00',
    'Friday at 7:62pm',
  ])
    assert.equal(detect('Booked an appointment for ' + time), undefined, time);
  for (const time of ['2027-03-14 at 2:30am', '2027-11-07 at 1:30am']) {
    assert.equal(bookedAppointment('Booked a table for ' + time, now, 'America/New_York'), undefined, time);
  }
});

test('moving the venue around a valid time never hides a conflicting detail', () => {
  const reports = ['I booked us a table', 'booked an appointment', 'our reservation is confirmed'];
  const places = ['Nuba', 'Big Way Hot Pot'];
  const dates = ['Friday', 'Jan 8th', '2027-01-08'];
  const suffixes = ['?', ' PST', ' or 8pm', ' under Sam', ' if possible', ' pending approval', ' cancelled'];
  for (const report of reports) {
    for (const place of places) {
      for (const date of dates) {
        for (const time of ['7 PM', '7:00pm', '19:00']) {
          for (const variant of [
            'at ' + place + ' for ' + date + ' at ' + time,
            'on ' + date + ' at ' + time + ' at ' + place,
            'for ' + date + ' at ' + place + ' at ' + time,
          ]) {
            const text = report + ' ' + variant;
            const result = detect(text);
            assert.equal(result?.location, place, text);
            assert.equal(result?.startsAt, '2027-01-09T02:00:00.000Z', text);
            for (const suffix of suffixes) assert.equal(detect(text + suffix), undefined, text + suffix);
          }
        }
      }
    }
  }
});

function conversation(...turns: string[]): Message[] {
  return turns.map((text, i) => ({
    id: String(i),
    at: new Date(Date.parse(now) + i * 1000).toISOString(),
    senderId: i % 2 ? 'b' : 'a',
    text,
  }));
}

test('context can supply day, time, venue, booking and agreement in different bubbles', () => {
  for (const turns of [
    ['Earls?', 'Friday at 7pm?', 'sounds good'],
    ['Earls?', 'Friday at 7pm?', 'yeah that sounds good'],
    ['Earls?', 'Friday at 7pm?', 'locked in'],
    ['Earls?', 'Friday at 7pm?', 'we snagged a table'],
    ['what about dinner at Earls?', 'Friday works', 'what time?', '7pm', 'bet'],
    ['dinner Friday?', '7pm?', 'at Earls', 'I’m down'],
    ['Earls on Friday?', '7pm works for me'],
    ['Friday at 7pm?', 'Earls?', 'let’s do it'],
    ['wanna grab dinner Friday at 7pm?', 'Earls?', 'it’s booked!'],
    ['can we do Earls?', 'Friday at 7pm', 'got us a table'],
    ['Earls for dinner Friday?', 'I got us a table at 7pm'],
    ['I booked us a table at Earls', 'what time?', 'Friday at 7pm'],
    ['Friday dinner at Earls?', 'I just made the reservation for 7pm'],
    ['we’re booked at Earls', 'what day?', 'Friday', 'and what time?', '7pm'],
  ]) {
    const history = conversation(...turns);
    const plan = groupAppointment(history, zone, []);
    assert.equal(plan?.location, 'Earls', turns.join(' / '));
    assert.equal(plan?.startsAt, '2027-01-09T02:00:00.000Z', turns.join(' / '));
    assert.deepEqual(
      plan?.sources,
      history.map((m) => m.id),
    );
    if (turns[1].startsWith('what ')) assert.equal(plan?.partner, undefined);
    else assert.deepEqual(new Set([plan?.requester, plan?.partner]), new Set(['a', 'b']));
  }
});

test('context never assumes a choice, consent, stale details or a booking from a bot', () => {
  for (const turns of [
    ['Earls?', 'Friday at 7pm?', 'maybe'],
    ['Earls?', 'Friday at 7pm?', 'what day?', 'sure'],
    ['Earls?', 'Friday at 7pm?', 'we’re on the waitlist', 'sure'],
    ['Earls?', 'Friday at 7pm?', 'the place called and cancelled', 'yes'],
    ['Earls?', 'Friday at 7pm?', '“it’s booked”'],
    ['Earls?', 'Friday at 7pm?', 'they said that it’s booked'],
    ['Earls?', 'Friday at 7pm?', 'booked it if the payment goes through'],
    ['Earls?', 'Friday at 7pm?', 'what do you think of that game?', 'yeah'],
    ['Earls?', 'Friday at 7pm?', 'meet me at 123 West Street', 'booked it!'],
    ['Earls?', 'today at 7am?', 'booked!'],
    ['Earls?', 'January 3 at 7pm?', 'booked!'],
    ['Earls?', '2026-01-01 at 7pm?', 'booked!'],
    ['Earls?', 'Friday at 7pm or 8pm?', 'I got the table'],
    ['Earls?', 'Friday at 7pm?', '9pm sounds good'],
    ['Earls?', 'Friday at 7pm?', 'don’t book it', 'booked it'],
    ['Earls?', 'Friday at 7pm?', 'I’ll try to book it'],
    ['Earls?', 'Friday at 7pm?', 'not booked yet'],
    ['Earls?', 'Friday at 7pm?', 'waitlist confirmed'],
    ['Earls?', 'Friday at 7pm?', 'I’m down if I can'],
    ['Earls?', 'Friday at 7pm?', 'what about Saturday?', 'sounds good'],
    ['Earls?', 'Friday at 7pm?', '8pm?', 'sounds good'],
    ['Earls?', 'Friday at 7pm?', 'the keg?', 'it’s booked!'],
    ['dinner?', 'Friday at 7pm?', 'I can’t make it', 'it’s booked!'],
    ['Earls?', 'Friday at 7?', 'sounds good'],
    ['dinner at Earls?', 'Friday?', 'it’s booked!'],
    ['Earls?', 'Friday at 7pm?', 'is it booked?'],
    ['Earls?', 'Friday at 7pm?', 'are you coming to school?', 'yes'],
    ['Earls?', 'Friday at 7pm?', '6045550123', 'booked it!'],
    ['dentist appointment?', 'Friday at 7pm?', 'it’s booked!'],
    ['dinner?', 'Friday at 7pm?', 'it’s booked for my parents'],
    ['Earls?', 'Friday at 7pm?', 'actually no', 'sure'],
    ['Friday?', '7pm?', 'sure'],
    ['I booked a table at Earls', 'Friday at 7pm?'],
    ['Earls?', 'Friday at 7pm?', 'sounds good?'],
  ])
    assert.equal(groupAppointment(conversation(...turns), zone, []), undefined, turns.join(' / '));
  for (const change of [
    { senderId: 'owner' },
    { voiceKey: 'voice' },
    { privateForm: true },
    { at: '2027-01-03T12:00:00Z' },
  ]) {
    const chat = conversation('Earls?', 'Friday at 7pm?', 'sounds good');
    Object.assign(chat[0], change);
    assert.equal(groupAppointment(chat, zone, []), undefined);
  }
  const chat = conversation('Earls?', 'Friday at 7pm?', 'sounds good');
  chat[2].replyTo = 'outside';
  assert.equal(groupAppointment(chat, zone, []), undefined);
  delete chat[2].replyTo;
  chat[2].senderId = 'b';
  assert.equal(groupAppointment(chat, zone, []), undefined);
});

test('resolve relative dates at the original message and require a second speaker for conversational agreement', () => {
  const chat = conversation('big way?', 'tomorrow at 7pm?', 'works for me');
  chat[0].at = '2027-01-05T06:58:00Z';
  chat[1].at = '2027-01-05T06:59:00Z';
  chat[2].at = '2027-01-05T07:00:00Z';
  const p = groupAppointment(chat, zone, []);
  assert.equal(p?.startsAt, '2027-01-06T02:00:00.000Z');
  assert.equal(p?.location, 'big way');
  for (const m of chat) m.senderId = 'a';
  assert.equal(groupAppointment(chat, zone, []), undefined);
  chat[2].text = 'booked it!';
  assert.equal(groupAppointment(chat, zone, [])?.partner, undefined);
});
