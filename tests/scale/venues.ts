import type { Scenario } from '../sim/engine';

type Step = Scenario['steps'][number];
type Speaker = Step['from'];

// Each path crosses 4 days × 10 activities × 25 destinations. Buildings,
// restaurants, meeting points and addresses are deliberately interleaved.
const days = ['Wednesday', 'Thursday', 'Friday', 'Saturday'];
const activities = [
  ['Breakfast', 9],
  ['Brunch', 11],
  ['Lunch', 12],
  ['Tea', 15],
  ['Coffee', 10],
  ['A walk', 14],
  ['Dinner', 18],
  ['Drinks', 19],
  ['Ice cream', 16],
  ['Boba', 13],
] as const;
const places = [
  'Metrotown',
  '42 Maple Road',
  'Granville Island Market',
  'Café Étoile',
  'Vancouver City Centre Station',
  'Pacific Centre',
  '1234 West 4th Ave',
  'Stanley Park',
  'JJ Bean',
  'Oakridge',
  'Richmond Centre',
  '68 King Street',
  'Waterfront Station',
  'Tim Hortons',
  'Northgate Plaza',
  'Brentwood',
  '104 Pine Lane',
  'Central Library',
  'Cactus Club',
  'Kitsilano Beach',
  'Harbour Square',
  '8 East 1st Avenue',
  'Lougheed',
  'Earls',
  'Willow Mall',
];
const openings = ['Up for', 'Down for', 'Meet for', 'You free for', 'Free for'];
const agreements = ['yes', 'yeah', 'sounds good', 'sure', 'works for me', 'yep', 'perfect'];

function slot(day: number, hour: number, minute: number) {
  // Independent oracle for the Jan 2027 dates, all in Vancouver at UTC−7.
  const instant = Date.UTC(2027, 0, day, hour + 7, minute);
  return {
    clock: String(hour % 12 || 12) + (minute ? ':' + minute : '') + (hour < 12 ? 'am' : 'pm'),
    startsAt: new Date(instant).toISOString(),
    reminderAt: new Date(instant - 86_400_000).toISOString(),
  };
}

export function venue(i: number): Scenario {
  if (!Number.isInteger(i) || i < 0 || i >= 20_000)
    throw new RangeError('Expected a venue index from 0 to 19999');
  const family = Math.floor(i / 1000);
  const weekday = Math.floor(i / 250) % days.length;
  const activity = Math.floor(i / places.length) % activities.length;
  // Rotating the starting place spreads address and proper name checks across
  // every activity even when sampling the corpus at regular intervals.
  const place = (i + 3 * weekday + activity + 7 * family) % places.length;
  const here = places[place];
  const there = places[(place + 1 + family) % places.length];
  const [title, hour] = activities[activity];
  const mix = place + weekday + activity + family;
  const minute = (mix % 4) * 15;
  const time = slot(6 + weekday, hour, minute);
  const activityText = openings[mix % openings.length] + ' ' + title.toLowerCase();
  const when = days[weekday] + ' at ' + time.clock;
  const yes = agreements[mix % agreements.length];
  const first = mix % 2 ? 'owner' : 'friend';
  const second = first === 'owner' ? 'friend' : 'owner';
  const steps: Step[] = [];

  function quiet(from: Speaker, text: string, count = 1, replyTo?: string) {
    steps.push({ from, text, expect: 'quiet', count, replyTo });
  }
  function update(
    from: Speaker,
    text: string,
    location: string | null,
    expect: 'confirm' | 'approval' | 'details' = 'confirm',
    at = time,
    replyTo?: string,
  ) {
    steps.push({
      from,
      text,
      expect,
      count: 1,
      replyTo,
      plan: {
        title,
        location,
        participants: [first, second],
        yes: [],
        startsAt: at.startsAt,
        status: expect === 'confirm' ? 'confirming' : expect === 'approval' ? 'approving' : 'rescheduling',
        reminderAt: expect === 'confirm' ? at.reminderAt : null,
      },
    });
  }
  function initial(location: string | null = null) {
    quiet(first, activityText + ' ' + when + (location ? ' at ' + location : '') + '?', 0);
    update(second, yes, location);
  }
  function scenario(label: string, why: string): Scenario {
    return { id: 'venue-' + i, title: label + ' · ' + title + ' · ' + when + ' · ' + here, why, steps };
  }
  switch (family) {
    case 0:
      quiet(first, activityText + ' at ' + here + ' on ' + when + '?', 0);
      update(second, yes, here);
      return scenario(
        'Venue before day',
        'A place named before the day should survive date parsing and appear in the first prompt.',
      );
    case 1:
      initial(here);
      return scenario(
        'Venue after clock',
        'The second “at” introduces a venue and must not overwrite the first time.',
      );
    case 2:
      quiet(first, activityText + ' ' + when + '?', 0);
      quiet(first, 'at ' + here, 0);
      update(second, yes, here);
      return scenario(
        'Venue in a new bubble',
        'A follow-up place before acceptance belongs to the same invitation.',
      );
    case 3:
      quiet(first, activityText + ' ' + when + '?', 0);
      update(second, yes + ', at ' + here, here);
      return scenario(
        'Venue in an acceptance',
        'The accepting friend can supply a missing destination in the same reply.',
      );
    case 4:
      initial();
      update(
        first,
        ['meet me at ', 'let’s meet at ', 'see you at ', 'I’ll meet you at '][mix % 4] + here,
        here,
      );
      return scenario(
        'First meeting point',
        'Adding the first agreed place should refresh the heart request immediately.',
      );
    case 5:
      initial();
      quiet(first, ['where?', 'where should we meet?', 'what place?', 'where at?'][mix % 4]);
      update(second, here, here);
      return scenario('Answering where', 'A recent location question makes a bare destination meaningful.');
    case 6:
      initial();
      quiet(second, 'how about ' + here + '?');
      update(first, yes, here, 'confirm', time, 'm3');
      return scenario(
        'Accepting a suggestion',
        'A location question should wait for the other participant to agree.',
      );
    case 7:
      initial();
      quiet(second, 'what about ' + here + '?');
      quiet(first, 'no', 1, 'm3');
      update(first, 'let’s meet at ' + there, there);
      return scenario(
        'Rejecting a suggestion',
        'Rejecting a quoted place should leave the original date open for an alternative.',
      );
    case 8:
      initial();
      quiet(second, 'how about ' + here + '?');
      quiet(second, yes);
      return scenario(
        'One speaker suggesting and agreeing',
        'A speaker cannot provide the other participant’s consent to their own venue question.',
      );
    case 9:
      initial();
      quiet(second, 'meet at ' + here + ' or ' + there + '?');
      quiet(first, 'either works');
      return scenario(
        'Two options remain open',
        'A flexible response still leaves two possible destinations.',
      );
    case 10:
      initial();
      quiet(first, here + ' or ' + there + '?');
      update(second, here + ' works for me', here);
      return scenario(
        'Choosing one of two venues',
        'Selecting one of two places should refresh the invitation once.',
      );
    case 11:
      initial();
      quiet(
        second,
        ['is there parking at ', 'do you work at ', 'did you go to ', 'did you get directions to '][mix % 4] +
          here +
          '?',
      );
      quiet(first, yes);
      return scenario(
        'A question about the destination',
        'Information about parking, work or a past visit is not an agreement to meet there.',
      );
    case 12: {
      initial(there);
      const later = slot(6 + weekday, hour + 1, minute);
      update('friend', 'can we do ' + later.clock + ' at ' + here + ' instead?', here, 'approval', later);
      update('owner', 'ok', here, 'confirm', later, 'followup');
      return scenario(
        'Move the time and venue',
        'Both edits should travel together through approval and the reminder should follow the new time.',
      );
    }
    case 13:
      initial(there);
      update('friend', 'change the location to ' + here, here, 'approval');
      quiet('friend', 'ok', 1, 'followup');
      update('owner', 'okay', here, 'confirm', time, 'followup');
      return scenario(
        'Owner approves a replacement',
        'Only the owner can approve replacing the original destination.',
      );
    case 14:
      initial(there);
      update('friend', 'can we change the location?', null, 'details');
      update('friend', here, here, 'approval', time, 'followup');
      update('owner', 'ok', here);
      return scenario(
        'A replacement without a name',
        'The assistant should ask where, then get approval and restore the reminder.',
      );
    case 15:
      initial(here);
      quiet(second, 'at ' + here.toLowerCase());
      return scenario(
        'Repeating a venue',
        'Differences in capitalization must not trigger another round of votes.',
      );
    case 16:
      initial(here);
      quiet(second, 'tennis Sunday at 11am?');
      steps.push({
        from: first,
        text: yes,
        expect: 'confirm',
        count: 2,
        index: 1,
        plan: {
          title: 'Tennis',
          location: null,
          startsAt: '2027-01-10T18:00:00.000Z',
          reminderAt: '2027-01-09T18:00:00.000Z',
          participants: [second, first],
          status: 'confirming',
          yes: [],
        },
      });
      steps.push({
        from: first,
        text: 'see you then',
        expect: 'quiet',
        count: 2,
        index: 0,
        plan: { title, location: here, startsAt: time.startsAt, reminderAt: time.reminderAt },
      });
      return scenario(
        'Another activity',
        'A new tennis invitation should neither inherit the original venue nor remove it from the first plan.',
      );
    case 17:
      initial();
      quiet(first, 'movie Sunday at 8pm?');
      quiet(first, 'at ' + here);
      steps.push({
        from: second,
        text: yes,
        expect: 'confirm',
        count: 2,
        index: 1,
        plan: {
          title: 'Movie',
          location: here,
          startsAt: '2027-01-11T03:00:00.000Z',
          reminderAt: '2027-01-10T03:00:00.000Z',
          status: 'confirming',
          yes: [],
        },
      });
      steps.push({
        from: first,
        text: 'sounds good',
        expect: 'quiet',
        count: 2,
        index: 0,
        plan: { title, location: null, startsAt: time.startsAt, reminderAt: time.reminderAt },
      });
      return scenario(
        'Second invitation in two messages',
        'The location following a new movie invitation belongs to the movie alone.',
      );
    case 18:
      initial();
      quiet(first, 'where should we meet?');
      steps.push({ from: second, text: here, expect: 'quiet', count: 1, at: '2027-01-04T21:30:00.000Z' });
      update(second, 'meet me at ' + here, here);
      return scenario(
        'After a long pause',
        'A stale question cannot attach a bare name, but a direct meeting instruction can supply it later.',
      );
    default:
      initial(there);
      quiet('guest', 'let’s meet at ' + here + ' instead');
      return {
        ...scenario(
          'A bystander suggests moving',
          'A third person outside the original agreement cannot replace the destination.',
        ),
        group: true,
      };
  }
}
