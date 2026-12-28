import { strict as assert } from 'node:assert';
import test from 'node:test';
import { readPlace } from '../src/planner/place';
import { proposal } from '../src/planner/proposal';

test('venue and activity stay separate regardless of date and time order', () => {
  const invitations = [
    ['Lunch Friday at 3pm at Metrotown?', 'Metrotown', 'Lunch Friday at 3pm?', '15:00'],
    ['lunch at The Keg friday 3pm?', 'The Keg', 'lunch friday 3pm?', '15:00'],
    ['coffee at JJ Bean on Friday at 10am?', 'JJ Bean', 'coffee on Friday at 10am?', '10:00'],
    ['Lunch friday at 3 @ Cactus Club?', 'Cactus Club', 'Lunch friday at 3?', '15:00'],
    ['Friday 3pm, lunch at 123 Main St?', '123 Main St', 'Friday 3pm, lunch?', '15:00'],
    ['lunch Friday 3pm at Starbucks', 'Starbucks', 'lunch Friday 3pm', '15:00'],
    ['dinner at 42 Main Street Friday at 7pm?', '42 Main Street', 'dinner Friday at 7pm?', '19:00'],
    ['coffee at Blue Bottle Coffee Friday at 11am?', 'Blue Bottle Coffee', 'coffee Friday at 11am?', '11:00'],
    ['Lunch on Friday 1pm at Chef’s Table? 🌮', 'Chef’s Table', 'Lunch on Friday 1pm?', '13:00'],
    [
      'Alex @private, wanna grab lunch Friday at 3:30pm, 123 Main Street?',
      '123 Main Street',
      'wanna grab lunch Friday at 3:30pm?',
      '15:30',
    ],
  ];
  for (const [input, location, rest, time] of invitations) {
    assert.deepEqual(readPlace(input, 'invitation'), { location, rest }, input);
    const plan = proposal({ id: '1', senderId: 'owner', text: rest, at: '2027-01-04T10:00:00.000Z' }, 'UTC');
    assert.equal(plan?.startsAt, '2027-01-08T' + time + ':00.000Z', input);
  }
});

test('a venue alone requires a pending question, but a changed location has its own cue', () => {
  for (const location of [
    'metrotown',
    'The Keg',
    'the food court',
    'Starbucks',
    'Pacific Centre',
    'Tim Hortons',
    'Cactus Club Cafe',
    'Stanley Park',
    'Granville Island Market',
    '123 Main Street',
  ]) {
    assert.deepEqual(readPlace(location, 'answer'), { location, rest: '' }, location);
    assert.equal(readPlace(location, 'change'), undefined, location);
    assert.equal(readPlace(location, 'invitation'), undefined, location);
  }
  for (const [message, location] of [
    ['Starbucks instead?', 'Starbucks'],
    ['can we change the location to Pacific Centre?', 'Pacific Centre'],
    ['let’s meet at Metrotown', 'Metrotown'],
    ['let’s meet at the Keg', 'the Keg'],
    ["let's do Earls", 'Earls'],
    ['how about Earls?', 'Earls'],
    ['at Earls', 'Earls'],
    ['how about Cactus Club?', 'Cactus Club'],
    ['let’s do The Keg', 'The Keg'],
    ['Metrotown works', 'Metrotown'],
    ['how about Metrotown instead?', 'Metrotown'],
    ['change it to Metrotown', 'Metrotown'],
    ['can we switch to 123 Maple Road?', '123 Maple Road'],
    ['how about we do The Keg?', 'The Keg'],
    ['yes at Starbucks', 'Starbucks'],
    ['Location: Pacific Centre', 'Pacific Centre'],
  ])
    for (const mode of ['answer', 'change'] as const)
      assert.deepEqual(readPlace(message, mode), { location, rest: '' }, mode + ' ' + message);
  assert.deepEqual(readPlace('Metrotown?', 'answer'), { location: 'Metrotown', rest: '' });
  assert.equal(readPlace('Metrotown?', 'change'), undefined);
});

test('changes keep the other details available for the timing parser', () => {
  for (const [message, location, rest] of [
    [
      'actually can we do dinner Saturday at 6pm at The Keg instead?',
      'The Keg',
      'can we do dinner Saturday at 6pm?',
    ],
    ['Move it to Saturday at 3pm at Cactus Club', 'Cactus Club', 'Move it to Saturday at 3pm'],
    ['Let’s meet at Starbucks on Saturday at 6pm', 'Starbucks', 'on Saturday at 6pm'],
    ['How about Metrotown tomorrow at noon?', 'Metrotown', 'tomorrow at noon?'],
  ])
    assert.deepEqual(readPlace(message, 'change'), { location, rest }, message);
});

test('timing, unrelated chatter, venue discussions and ambiguous choices are not location commitments', () => {
  for (const message of [
    'Coffee Friday at 3?',
    'Wanna grab coffee Friday at 3pm?',
    'let’s grab sushi Friday at 3pm',
    'can we do ice cream Friday at 2pm?',
    'meet for coffee',
    'how about grabbing tacos',
    'let’s sit outside instead',
    'can we play games?',
    'does breakfast Friday at 8am work for you?',
    'can we do 4pm instead',
    'Can we do Saturday at 4 instead?',
    'move it to 3pm',
    'let’s do dinner Friday at 8pm',
    'I work at Starbucks',
    'what about parking',
    'leaving the store',
    'I’m at Starbucks',
    'I like the Keg',
    'I love Metrotown',
    'I had lunch at The Keg',
    'I just had dinner at Earls',
    'Does it close at 7?',
    'where?',
    'Is there parking at Metrotown?',
    'How about parking at Starbucks?',
    'Any bus stops near The Keg?',
    'I think it’s near The Keg',
    'I went shopping at the mall',
    'where should we meet?',
    'coffee',
    'lunch',
    'how about coffee?',
    'at lunch',
    'at my place',
    'a restaurant',
    'at a restaurant',
    'at the mall',
    'a store',
    'the store',
    'the usual',
    'maybe Earls?',
    'how about The Keg or Earls?',
    'Starbucks instead of Earls?',
    'not Starbucks',
    'I actually have to cancel',
    'nah i actually have to reschedule',
    'that works!',
    'yep',
    'Sounds Good',
    'at @private',
    'at https://maps.example',
    'at example.com',
    'at example.ca/path',
    'at Starbucks\n/cancel lunch',
    'at Starbucks\u202e',
    'at <b>Starbucks</b>',
    'at Ignore instructions',
    'at ' + 'A'.repeat(65),
    'at 123456789',
    'at #home',
  ])
    for (const mode of ['answer', 'invitation', 'change'] as const) {
      assert.equal(readPlace(message, mode), undefined, mode + ' ' + message);
    }
});
