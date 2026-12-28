import type { Scenario } from '../sim/engine';

// 25 activities × 10 calendar situations × 10 kinds of invitation × 10 start times.
// A slot is an actual appointment, in quarter-hour steps within an activity's usual hours.
type Activity = [title: string, verb: string, venue: string, firstHour: number, noun?: string];
const activities: Activity[] = [
  ['Breakfast', 'get breakfast', 'Sunrise Bakery', 7],
  ['Brunch', 'have brunch', 'The Garden Cafe', 10],
  ['Lunch', 'grab lunch', 'The Keg', 12],
  ['Dinner', 'have dinner', 'Earls', 18],
  ['Coffee', 'grab coffee', 'JJ Bean', 8],
  ['Boba', 'get boba', 'Metrotown', 15],
  ['Ice cream', 'get ice cream', 'Salt and Straw', 14],
  ['Tea', 'have tea', 'Willow Cafe', 14],
  ['Drinks', 'go for drinks', 'Harbour Bar', 18],
  ['Pizza', 'get pizza', 'Main Street Pizzeria', 17],
  ['Sushi', 'grab sushi', 'Pacific Centre', 17],
  ['Ramen', 'go for ramen', 'Jinya', 17],
  ['Tacos', 'grab tacos', 'Market Square', 12],
  ['Burgers', 'get burgers', 'Central Grill', 17],
  ['A walk', 'go for a walk', 'Riverside Park', 10],
  ['A run', 'go for a run', 'Sunset Beach', 7],
  ['A hike', 'go for a hike', 'Mountain View Park', 8],
  ['Tennis', 'play tennis', 'Oak Park', 14],
  ['Pickleball', 'play pickleball', 'Pine Valley Club', 15],
  ['Basketball', 'play basketball', 'Cedar Court', 16],
  ['Soccer', 'play soccer', 'Maple Park', 13],
  ['Yoga', 'do yoga', 'Harmony Studio', 8],
  ['Movie', 'catch a movie', 'Grand Cinema', 18, 'a movie'],
  ['Game night', 'have a game night', 'West Hall', 18],
  ['Study session', 'have a study session', 'Central Library', 14, 'a study session'],
];

// Fixed local dates and UTC offsets in minutes deliberately avoid the production date
// parser, time zone resolver and reminder calculator. The final two offsets describe
// the day before and the day of the meeting. Both DST cases are after the clock change.
type CalendarCase = [
  day: string,
  zone: string,
  sent: string,
  meeting: string,
  sentOffset: number,
  meetingOffset?: number,
];
const calendars: CalendarCase[] = [
  ['today', 'America/Vancouver', '2027-01-04T06:00', '2027-01-04', -420],
  ['tmrw', 'Asia/Kolkata', '2027-01-04T12:00', '2027-01-05', 330],
  ['Wednesday', 'America/Toronto', '2027-01-04T10:00', '2027-01-06', -300],
  ['Thu', 'Asia/Tokyo', '2027-01-04T10:00', '2027-01-07', 540],
  ['Friday', 'America/Vancouver', '2027-01-04T10:00', '2027-01-08', -420],
  ['Saturday', 'Australia/Sydney', '2027-01-04T10:00', '2027-01-09', 660],
  ['Sunday', 'America/New_York', '2027-03-10T10:00', '2027-03-14', -300, -240],
  ['Nov 7', 'America/Los_Angeles', '2027-11-04T10:00', '2027-11-07', -420, -480],
  ['Jan 1', 'Pacific/Auckland', '2027-12-30T10:00', '2028-01-01', 780],
  ['Feb 29', 'Europe/London', '2028-02-26T10:00', '2028-02-29', 0],
];

const replies = [
  'yea',
  'I’m down',
  'sounds great!',
  'yep',
  'that works for me',
  'sure thing',
  'bet',
  'absolutely',
  'count me in',
  'for sure',
  'I’m totally in',
  'deal',
  'yes!! 🙌',
  'see you then',
  'I can make it',
  'let’s do it',
  'perfect',
  'I’ll be there',
  'sounds like a plan',
  'ok bet',
];
const iso = (ms: number) => new Date(ms).toISOString();
const dayMs = 86_400_000;

export function invitation(i: number): Scenario {
  if (!Number.isInteger(i) || i < 0 || i >= 25_000) throw RangeError('Expected invitation index 0–24999');
  const activity = Math.floor(i / 1000);
  const calendar = Math.floor(i / 100) % 10;
  const format = Math.floor(i / 10) % 10;
  const slot = i % 10;
  const [title, verb, venue, firstHour, noun = title.toLowerCase()] = activities[activity];
  const [day, timeZone, sent, meeting, offset, meetingOffset = offset] = calendars[calendar];
  const minutes = firstHour * 60 + slot * 15;
  const hour = Math.floor(minutes / 60);
  const mm = String(minutes % 60).padStart(2, '0');
  const meridiem = hour < 12 ? 'am' : 'pm';
  const clock = (hour % 12 || 12) + (mm === '00' ? '' : ':' + mm);
  const time = clock + meridiem;
  const military = hour < 10 || hour > 12 ? String(hour).padStart(2, '0') + ':' + mm : time;
  const short = clock + meridiem[0];
  const casual = ['Breakfast', 'Lunch', 'Dinner', 'Game night'].includes(title) ? clock : time;
  const answer = replies[(i + calendar + activity) % replies.length];
  const author = (activity + calendar + slot + format) % 2 ? 'owner' : 'friend';
  const partner = author === 'owner' ? 'friend' : 'owner';
  const label = noun[0].toUpperCase() + noun.slice(1);
  const options: [string[], string, string | null, string][] = [
    [
      [`Wanna ${verb} ${day} at ${casual}?`],
      answer,
      null,
      'Activity context can disambiguate a short clock.',
    ],
    [
      [`How about ${noun} ${day} at ${time} at ${venue}?`],
      answer,
      venue,
      'The second at introduces the venue.',
    ],
    [
      [`Are you free for ${noun} ${day}?`, `at ${time}?`],
      answer,
      null,
      'The clock arrives in the next message.',
    ],
    [
      [`Would you like to ${verb} ${day} at ${clock} ${meridiem[0]}.m.?`],
      answer,
      null,
      'A dotted clock suffix sets the time of day.',
    ],
    [
      [`Fancy ${noun} ${day}?`, `@ ${short}?`, `at ${venue}`],
      answer,
      venue,
      'The invitation spans three messages before agreement.',
    ],
    [
      [`Let’s ${verb} ${day} at ${time}`],
      `yes, at ${venue}`,
      venue,
      'The answer both agrees and names the venue.',
    ],
    [
      [`Hey, wanna ${verb} ${day} at ${military}?`],
      answer,
      null,
      'The written clock determines the local start.',
    ],
    [
      [`Want to ${verb} at ${venue} ${day} at ${time}?`],
      answer,
      venue,
      'The venue comes before the date and time.',
    ],
    [[`${label} ${day} at ${time}?`], answer, null, 'A short invitation can include every required detail.'],
    [
      [`Are you down for ${noun} ${day} at ${time}?`],
      answer,
      null,
      'The reply explicitly accepts the proposed outing.',
    ],
  ];
  const [ask, response, location, why] = options[format];
  const now = Date.parse(sent + 'Z') - offset * 60_000;
  const wall = Date.parse(meeting + 'T00:00:00Z') + minutes * 60_000;
  const start = wall - meetingOffset * 60_000;
  const checkIn = wall - dayMs - offset * 60_000;
  const acceptedAt = now + ask.length * 1000;
  const reminderAt = start - acceptedAt >= dayMs && checkIn > acceptedAt ? iso(checkIn) : null;
  return {
    id: 'invite-' + i,
    title: `${title} ${day} at ${time} in ${timeZone}`,
    why,
    timeZone,
    now: iso(now),
    steps: [
      ...ask.map((text) => ({ from: author, text, expect: 'quiet' as const, count: 0 }) as const),
      {
        from: partner,
        text: response,
        expect: 'confirm',
        count: 1,
        plan: {
          title,
          startsAt: iso(start),
          location,
          reminderAt,
          status: 'confirming',
          participants: [author, partner],
          yes: [],
        },
      },
    ],
  };
}
