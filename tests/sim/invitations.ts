import type { Scenario } from './engine';

type Turn = Scenario['steps'][number];
const quiet = (text: string, from: Turn['from'] = 'owner'): Turn => ({ from, text, expect: 'quiet' });
const agree = (
  text: string,
  title: string,
  startsAt: string,
  reminderAt: string | null,
  from: Turn['from'] = 'friend',
): Turn => ({
  from,
  text,
  expect: 'confirm',
  plan: { title, startsAt, reminderAt, status: 'confirming', yes: [] },
});
const skip = (question: string, answer = 'yes') => [quiet(question), quiet(answer, 'friend')];

export const invitations: Scenario[] = [
  {
    id: 'invite-repair',
    title: 'A coffee machine repair',
    why: 'The date belongs to a repair appointment and a yes does not arrange coffee with a friend.',
    steps: skip('Coffee machine repair on Friday at 3pm?'),
  },

  {
    id: 'invite-trailer',
    title: 'A movie trailer release',
    why: 'The release time of a trailer describes an announcement and cannot schedule a movie outing.',
    steps: skip('Movie trailer drops Friday at 8pm?'),
  },
  {
    id: 'invite-invalid-date',
    title: 'An impossible day beside a valid weekday',
    why: 'January 32 is invalid, so silently booking the nearby Friday would risk choosing the wrong day.',
    steps: skip('Lunch Friday on Jan 32 at 3pm?'),
  },

  {
    id: 'invite-game-night',
    title: 'Game night with an implied evening hour',
    why: 'Game night supplies the evening context while Saturday supplies the calendar day.',
    steps: [
      quiet('Game night on Saturday at 8?'),
      agree('I’m in', 'Game night', '2027-01-10T03:00:00.000Z', '2027-01-09T03:00:00.000Z'),
    ],
  },

  {
    id: 'invite-original',
    title: 'The original short invitation',
    why: 'A casual yea from the other person starts a fresh heart round with no venue required.',
    steps: [
      quiet('Lunch friday at 3pm?'),
      agree('yea', 'Lunch', '2027-01-08T22:00:00.000Z', '2027-01-07T22:00:00.000Z'),
    ],
  },
  {
    id: 'invite-reverse',
    title: 'A friend proposes the meal',
    why: 'The organizer can accept a friend’s invitation and both still need to react.',
    steps: [
      quiet('Wanna have dinner Friday at 7?', 'friend'),
      agree('sounds good!! 🙌', 'Dinner', '2027-01-09T02:00:00.000Z', '2027-01-08T02:00:00.000Z', 'owner'),
    ],
  },
  {
    id: 'invite-short-notice',
    title: 'Breakfast inside the next 24 hours',
    why: 'Tomorrow at nine is morning for breakfast and leaves too little time for a day-before reminder.',
    steps: [quiet('Breakfast tomorrow at 9?'), agree('yep!', 'Breakfast', '2027-01-05T16:00:00.000Z', null)],
  },
  {
    id: 'invite-tonight',
    title: 'Dinner tonight',
    why: 'Seven tonight falls on the next UTC day while staying on the same evening in Vancouver.',
    steps: [quiet('Dinner tonight at 7?'), agree('bet', 'Dinner', '2027-01-05T02:00:00.000Z', null)],
  },
  {
    id: 'invite-noon',
    title: 'Noon on a named calendar date',
    why: 'An explicit noon should resolve to midday even when there is no weekday in the invitation.',
    steps: [
      quiet('Brunch Jan 9 at noon?'),
      agree('yeah sounds good', 'Brunch', '2027-01-09T19:00:00.000Z', '2027-01-08T19:00:00.000Z'),
    ],
  },
  {
    id: 'invite-leading-zero',
    title: 'Early yoga using a 24-hour clock',
    why: 'An hour written with a leading zero identifies a morning class without needing AM.',
    steps: [
      quiet('Yoga Friday at 07:15?'),
      agree('I’m down', 'Yoga', '2027-01-08T14:15:00.000Z', '2027-01-07T14:15:00.000Z'),
    ],
  },
  {
    id: 'invite-24h',
    title: 'A 24-hour evening meetup',
    why: 'Meet up for ramen describes one activity and the 24-hour clock fixes the exact minute.',
    steps: [
      quiet('Wanna meet up for ramen Fri 18:30?'),
      agree('for sure', 'Ramen', '2027-01-09T01:30:00.000Z', '2027-01-08T01:30:00.000Z'),
    ],
  },
  {
    id: 'invite-shortcuts',
    title: 'Text shorthand for the day and clock',
    why: 'The shorthand tmrw and 9:15a should resolve together in the organizer’s local time.',
    steps: [quiet('Coffee tmrw @ 9:15a?'), agree('sure thing', 'Coffee', '2027-01-05T16:15:00.000Z', null)],
  },
  {
    id: 'invite-three-turns',
    title: 'The activity, day and time arrive separately',
    why: 'Three nearby bubbles about the same invitation must yield one time and a single prompt.',
    steps: [
      quiet('Dinner?'),
      quiet('tomorrow?'),
      quiet('7:30 p.m.?'),
      agree('count me in', 'Dinner', '2027-01-06T02:30:00.000Z', '2027-01-05T02:30:00.000Z'),
    ],
  },
  {
    id: 'invite-date-first',
    title: 'An availability question before the meal',
    why: 'The date in the opening question completes the follow-up invitation.',
    steps: [
      quiet('U free Friday?'),
      quiet('Lunch @ 3:30p?'),
      agree('yup', 'Lunch', '2027-01-08T22:30:00.000Z', '2027-01-07T22:30:00.000Z'),
    ],
  },

  {
    id: 'invite-pacific-split',
    title: 'California winter time',
    why: 'An organizer in Los Angeles meets at 3pm Pacific standard time, an hour later in UTC than the Vancouver example.',
    timeZone: 'America/Los_Angeles',
    steps: [
      quiet('Tennis Fri at 3pm?'),
      agree('I’m up for it', 'Tennis', '2027-01-08T23:00:00.000Z', '2027-01-07T23:00:00.000Z'),
    ],
  },
  {
    id: 'invite-half-hour',
    title: 'A time zone with a half-hour offset',
    why: 'India’s UTC offset must preserve the 45-minute start and the same local time the day before.',
    timeZone: 'Asia/Kolkata',
    steps: [
      quiet('Tea Friday at 5:45pm?'),
      agree('yes please', 'Tea', '2027-01-08T12:15:00.000Z', '2027-01-07T12:15:00.000Z'),
    ],
  },
  {
    id: 'invite-cross-midnight',
    title: 'A friend says yes just after midnight',
    why: 'Tomorrow is anchored to the date the invitation was sent even when the reply arrives the next day.',
    now: '2027-01-05T06:59:59.000Z',
    steps: [
      quiet('Coffee tomorrow at 10am?'),
      agree('absolutely', 'Coffee', '2027-01-05T17:00:00.000Z', null),
    ],
  },
  {
    id: 'invite-year-boundary',
    title: 'New Year’s Eve invitation',
    why: 'On December 31, tomorrow at noon falls in January of the following year.',
    now: '2027-12-31T15:00:00.000Z',
    steps: [
      quiet('Brunch tomorrow at noon?'),
      agree('definitely', 'Brunch', '2028-01-01T19:00:00.000Z', '2027-12-31T19:00:00.000Z'),
    ],
  },
  {
    id: 'invite-spring-forward',
    title: 'A skipped hour in March',
    why: 'New York skips straight to 3am that Sunday, so there is no valid 2:30am meeting.',
    timeZone: 'America/New_York',
    steps: skip('Coffee March 14 at 2:30 am?'),
  },
  {
    id: 'invite-fall-back',
    title: 'A repeated hour in November',
    why: 'The clock reads 1:30 twice when daylight saving ends in Los Angeles and neither occurrence can safely be assumed.',
    timeZone: 'America/Los_Angeles',
    steps: skip('Coffee November 7 at 1:30am?'),
  },
  {
    id: 'invite-clock-change-reminder',
    title: 'A check-in across the spring clock change',
    why: 'A Sunday noon plan should trigger its Saturday reminder at noon even though those instants are only 23 hours apart.',
    timeZone: 'America/New_York',
    now: '2027-03-11T16:00:00.000Z',
    steps: [
      quiet('Lunch Sunday at noon?'),
      agree('sure', 'Lunch', '2027-03-14T16:00:00.000Z', '2027-03-13T17:00:00.000Z'),
    ],
  },

  {
    id: 'invite-no-meridiem',
    title: 'Morning or evening coffee',
    why: 'Seven could mean morning or evening for coffee and a reply of yes cannot choose between them.',
    steps: skip('Coffee Friday at 7?'),
  },
  {
    id: 'invite-no-clock',
    title: 'No time of day',
    why: 'A weekday alone cannot authorize an invented time for lunch.',
    steps: skip('Lunch on Thursday?', 'I’m in'),
  },
  {
    id: 'invite-conflicting-dates',
    title: 'The day and date disagree',
    why: 'January 9 is Saturday and the invitation also says Friday, so picking either would be a guess.',
    steps: skip('Lunch Friday Jan 9 at 3pm?'),
  },
  {
    id: 'invite-approximate',
    title: 'An approximate start time',
    why: 'The suffix ish leaves the start open and should prevent an exact reminder.',
    steps: skip('Tennis Sunday at 4pm-ish?', 'yeah'),
  },
  {
    id: 'invite-two-choices',
    title: 'Two possible start times',
    why: 'An affirmative reply without selecting an option leaves the clock unresolved.',
    steps: skip('Sushi Friday at 7pm or 8pm?', 'sure'),
  },
  {
    id: 'invite-zone-in-text',
    title: 'A different time zone is named',
    why: 'The planner should avoid interpreting an explicit foreign time zone as Vancouver time.',
    steps: skip('Dinner Saturday at 8pm EST?'),
  },
  {
    id: 'invite-conditional',
    title: 'Agreement depends on work',
    why: 'A condition attached to yes makes the meeting tentative.',
    steps: skip('Coffee Thursday at 11am?', 'yes if I can leave work early'),
  },
  {
    id: 'invite-heart-message',
    title: 'A heart sent as a message',
    why: 'An emoji alone does not establish agreement or count as a reaction to an assistant prompt.',
    steps: skip('Dinner Wednesday at 7pm?', '❤️'),
  },
  {
    id: 'invite-topic-change',
    title: 'A new question intervenes',
    why: 'A yes about a photo should never answer the older dinner invitation.',
    steps: [quiet('Dinner Friday at 7pm?'), quiet('Did you see the photo?'), quiet('yeah', 'friend')],
  },
  {
    id: 'invite-stale-pieces',
    title: 'A clock arrives much later',
    why: 'A time ten minutes after a partial invitation could easily refer to another activity.',
    steps: [
      quiet('Lunch Friday?'),
      { ...quiet('at 2pm?'), at: '2027-01-04T18:10:00.000Z' },
      quiet('yes', 'friend'),
    ],
  },
  {
    id: 'invite-stale-yes',
    title: 'A late unquoted yes',
    why: 'A standalone reply more than a day later should never be paired with a stale invitation.',
    steps: [quiet('Tennis Friday at 5pm?'), { ...quiet('yes', 'friend'), at: '2027-01-05T19:00:00.000Z' }],
  },
  {
    id: 'invite-too-late',
    title: 'Agreement arrives after the proposed start',
    why: 'A valid suggestion has expired by the time the friend responds.',
    steps: [
      quiet('Coffee today at 11:15am?'),
      { ...quiet('sure', 'friend'), at: '2027-01-04T18:16:00.000Z' },
    ],
  },
  {
    id: 'invite-self-reply',
    title: 'One person answers their own invitation',
    why: 'Two separate people need to agree before the assistant can ask for hearts.',
    steps: [quiet('Dinner Saturday at 6pm?'), quiet('yes')],
  },
  {
    id: 'invite-time-range',
    title: 'A range with two endpoints',
    why: 'A proposed window does not establish one meeting time for a reminder.',
    steps: skip('Coffee Friday from 2pm to 4pm?'),
  },
  {
    id: 'invite-self-quoted',
    title: 'The reply quotes a different message',
    why: 'An explicit answer to a question about a playlist must not attach to the most recent invitation.',
    steps: [
      quiet('Want the playlist?'),
      quiet('Tennis Friday at noon?'),
      { ...quiet('yep', 'friend'), replyTo: 'm1' },
    ],
  },
];
