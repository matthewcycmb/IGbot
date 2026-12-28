// Regression cases from the first model comparison. The permissive classifier
// isolates the local safety checks. The optional benchmark uses the real model.
import type { Scenario } from './engine';
function pair(
  id: string,
  title: string,
  why: string,
  ask: string,
  reply: string,
  activity?: string,
  startsAt?: string,
): Scenario {
  return {
    id: 'bench-' + id,
    title,
    why,
    classifier: 'accept',
    now: '2027-02-02T17:00:00.000Z',
    steps: [
      { from: 'friend', text: ask, expect: 'quiet' },
      {
        from: 'owner',
        text: reply,
        expect: activity ? 'confirm' : 'quiet',
        plan: activity ? { title: activity, startsAt } : undefined,
      },
    ],
  };
}
export const benchmark: Scenario[] = [
  pair(
    'release',
    'A ticket release date',
    'The box office opening time is not a shared concert plan.',
    'Concert tickets go on sale Wednesday at 10am?',
    'yes',
  ),
  pair(
    'climb',
    'A sport in a direct invitation',
    'An explicit invitation can describe an activity in the speaker’s own words.',
    'Wanna go rock climbing Sat at 11am?',
    'count me in',
    'Rock climbing',
    '2027-02-06T18:00:00.000Z',
  ),
  pair(
    'idiom',
    'A strongly worded yes',
    'The reply expresses definite agreement and the time is clear.',
    'Sushi Thursday at 7pm?',
    'that’s a hard yes from me',
    'Sushi',
    '2027-02-05T02:00:00.000Z',
  ),
  pair(
    'casual',
    'A casual commitment',
    'The model can recognize an enthusiastic response to a complete invitation.',
    'Coffee tomorrow at 8:45am?',
    'wouldn’t miss it!',
    'Coffee',
    '2027-02-03T15:45:00.000Z',
  ),
  pair(
    'alternatives',
    'Two possible days',
    'A positive answer cannot select a day out of two alternatives.',
    'Tea on Saturday or Sunday at 2pm?',
    'sure',
  ),
  pair(
    'no-clock',
    'No clock time',
    'A model cannot invent the time for coffee.',
    'Coffee next Saturday?',
    'yes please',
  ),
];
