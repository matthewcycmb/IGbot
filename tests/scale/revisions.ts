import type { Scenario } from '../sim/engine';

type Step = Scenario['steps'][number];
type Participant = Step['from'];

// Every path runs against 10 different activities, 5 weekdays, 5 clocks
// and both a chosen venue and an open venue. All dates are in January 2027.
const activities = [
  ['breakfast', 'grab', 7, 'Breka'],
  ['brunch', 'do', 10, 'Jam Cafe'],
  ['lunch', 'have', 12, 'The Keg'],
  ['coffee', 'grab', 14, 'JJ Bean'],
  ['dinner', 'have', 18, 'Earls'],
  ['sushi', 'get', 17, 'Minami'],
  ['ramen', 'get', 18, 'Jinya'],
  ['tennis', 'play', 15, 'Stanley Park'],
  ['pickleball', 'play', 14, 'Queen Elizabeth Park'],
  ['basketball', 'play', 16, 'Trout Lake Park'],
] as const;
const days = ['Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const replies = [
  'yea',
  'yeah',
  'sounds good',
  'yep',
  'sure',
  'bet',
  'I’m in',
  'count me in',
  'I’m down',
  'absolutely',
];
const approvals = ['ok', 'okay', 'ok!', 'ok, sounds good', 'ok 👍'];
const pad = (n: number) => String(n).padStart(2, '0');
function clock(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return (hour % 12 || 12) + (minute ? ':' + pad(minute) : '') + (hour < 12 ? 'am' : 'pm');
}

// Vancouver is UTC−7 in this fixture. Derive expectations independently of
// the planner, including the rollover into the next UTC date for dinner.
const instant = (day: number, minutes: number) =>
  new Date(Date.UTC(2027, 0, day + 6, 7, minutes)).toISOString();

export function revision(i: number): Scenario {
  if (!Number.isInteger(i) || i < 0 || i >= 20_000) throw new RangeError('Expected revision 0 through 19999');
  const path = Math.floor(i / 500);
  // Rotate the schedule order so evenly spaced samples exercise all 10 activities.
  const slot = (i + path * 17) % 500;
  const [activity, verb, hour, venue] = activities[slot % 10];
  const day = Math.floor(slot / 10) % days.length;
  const other = (day + 1 + (slot % 4)) % days.length;
  const time = hour * 60 + (Math.floor(slot / 50) % 5) * 30;
  const later = time + [15, 30, 45, 60][(path + slot) % 4];
  const location = slot >= 250 ? venue : null;
  const title = activity[0].toUpperCase() + activity.slice(1);
  const opener = ['Can we ' + verb, 'Are we on for', 'Shall we ' + verb][(path + slot) % 3];
  const question = `${opener} ${activity} on ${days[day]} at ${clock(time)}${location ? ' at ' + location : ''}?`;
  const from: Participant = (path + slot) % 2 ? 'friend' : 'owner';
  const to = from === 'owner' ? 'friend' : 'owner';
  const ok = approvals[(slot + path) % approvals.length];
  const start = instant(day, time);
  const moved = instant(day, later);
  const next = instant(other, time);
  const both = instant(other, later);
  const textOnly = (text: string, from: Participant = 'friend', replyTo?: string): Step => ({
    text,
    from,
    replyTo,
    expect: 'quiet',
    count: 1,
  });
  const action = (
    text: string,
    expect: Step['expect'],
    startsAt = start,
    from: Participant = 'friend',
    replyTo?: string,
  ): Step => ({
    text,
    from,
    replyTo,
    expect,
    count: 1,
    plan: { title, startsAt, location, participants: [fromFirst, to], yes: [] },
  });
  const fromFirst = from;
  const confirm = (text: string, startsAt: string, replyTo?: string, from: Participant = 'owner'): Step => {
    const step = action(text, 'confirm', startsAt, from, replyTo);
    step.plan!.reminderAt = new Date(Date.parse(startsAt) - 86_400_000).toISOString();
    return step;
  };
  const steps: Step[] = [
    { from, text: question, expect: 'quiet', count: 0 },
    confirm(replies[(path + slot) % replies.length], start, undefined, to),
  ];
  const track = (name: string, why: string, ...changes: Step[]): Scenario => ({
    id: 'change-' + i,
    title: `${name} · ${days[day]} ${activity} at ${clock(time)}${location ? ' at ' + location : ''}`,
    why,
    steps: [...steps, ...changes],
    group: changes.some((m) => m.from === 'guest'),
  });
  const move = () => action(`can we do ${clock(later)} instead?`, 'approval', moved);
  const moveDay = () => action(`change the date to ${days[other]}`, 'approval', next);
  const changeBoth = () => action(`how about ${days[other]} at ${clock(later)}?`, 'approval', both);
  const ask = () => action('nah i actually have to cancel', 'choice');
  const details = () => action('reschedule', 'details');

  switch (path) {
    case 0:
      return track(
        'Repeated withdrawal',
        'Repeating a personal withdrawal keeps one choice open. A final answer ends the plan.',
        ask(),
        textOnly('nah I actually have to cancel', 'owner'),
        action('js cancel', 'cancelled', start, 'friend', 'followup'),
      );
    case 1:
      return track(
        'Change of heart',
        'A cancellation can turn into a new proposal, subject to owner approval.',
        ask(),
        action('just reschedule', 'details', start, 'owner'),
        changeBoth(),
        confirm(ok, both),
      );
    case 2:
      return track(
        'Duplicate command',
        'A direct command closes the plan once, even if the sender repeats it.',
        action('/cancel', 'cancelled', start, 'owner'),
        textOnly('/cancel', 'owner'),
      );
    case 3:
      return track(
        'Named cancellation',
        'A delayed yes cannot restore a cancelled plan.',
        action('/cancel ' + activity, 'cancelled'),
        textOnly('yes', 'owner', 'p2'),
      );
    case 4:
      return track(
        'Wrong weekday',
        'Only a matching weekday can cancel the current plan.',
        textOnly('cancel ' + days[other] + ' ' + activity),
        action('cancel ' + days[day] + ' ' + activity, 'cancelled'),
      );
    case 5:
      return track(
        'Calling it off',
        'A firm cancellation followed by an acknowledgment needs no follow-up.',
        action('let’s call it off', 'cancelled'),
        textOnly('okay', 'owner'),
      );
    case 6:
      return track(
        'Unable to attend',
        'An explicit withdrawal ends the two-person plan and clears its reminder.',
        action('sorry I can’t make it on ' + days[day], 'declined'),
        textOnly('ok', 'owner'),
      );
    case 7:
      return track(
        'Unrelated no',
        'A reply about a ride leaves the plan untouched. A direct negative reply to the prompt declines it.',
        textOnly('do you need a ride?', 'owner'),
        textOnly('nah'),
        action('nope', 'declined', start, 'friend', 'prompt'),
      );
    case 8:
      return track(
        'Conflict on a different day',
        'An unavailable day only matters if it matches the plan.',
        textOnly('I can’t make it on ' + days[other]),
        action('count me out', 'declined'),
      );
    case 9:
      return track(
        'Tentative cancellation',
        'Questions, uncertainty and negation do not authorize cancelling.',
        textOnly('should we cancel ' + activity + '?'),
        textOnly('I might have to cancel', 'owner'),
        textOnly('actually don’t cancel it', 'owner'),
      );
    case 10:
      return track(
        'Other commitments',
        'A flight or appointment can be moved without affecting a social plan.',
        textOnly('I have to cancel my flight'),
        textOnly('I need to reschedule my appointment to ' + days[other] + ' at ' + clock(later)),
      );
    case 11:
      return track(
        'Identical details',
        'Repeating the same time and date leaves the existing round alone.',
        textOnly(`can we do ${days[day]} at ${clock(time)} instead?`),
        textOnly('yes', 'owner'),
      );
    case 12:
      return track(
        'Repeated request',
        'Only one follow-up is needed when both people ask to move the event.',
        details(),
        textOnly('I need to reschedule', 'owner'),
        action(days[other] + ' at ' + clock(later), 'approval', both, 'friend', 'followup'),
        confirm(ok, both),
      );
    case 13:
      return track(
        'Unresolved alternatives',
        'Only a single definite replacement may go to the organizer for approval.',
        details(),
        textOnly(days[day] + ' or ' + days[other] + '?'),
        textOnly('maybe ' + days[other] + ' at ' + clock(later)),
        action(days[other] + ' at ' + clock(later), 'approval', both, 'friend', 'followup'),
      );
    case 14:
      return track(
        'Named reschedule',
        'A request naming the activity asks for details before approval.',
        action('can we reschedule ' + activity + '?', 'details'),
        action(days[other] + '?', 'approval', next, 'owner'),
        confirm(ok, next, 'followup'),
      );
    case 15:
      return track(
        'Push back',
        'A new hour keeps the original day and any venue already chosen.',
        action(`can we push ${activity} back to ${clock(later)}?`, 'approval', moved),
        confirm(ok, moved),
      );
    case 16:
      return track(
        'Date only',
        'Changing the day preserves the local hour and recalculates the reminder.',
        moveDay(),
        confirm(ok, next),
      );
    case 17:
      return track(
        'Time only',
        'A different clock on the same day resets the heart round.',
        move(),
        confirm(ok, moved),
      );
    case 18:
      return track(
        'New day and clock',
        'The new date and time must both appear in the owner-approved version.',
        changeBoth(),
        confirm(ok, both, 'followup'),
      );
    case 19:
      return track(
        'Cancel while deciding',
        'A late reply to a withdrawn approval cannot revive the proposed event.',
        move(),
        action('let’s cancel it', 'cancelled', moved, 'owner'),
        textOnly('ok', 'owner', 'f3'),
      );
    case 20:
      return track(
        'Wrong approver',
        'The friend cannot authorize a change even when quoting the approval request.',
        move(),
        textOnly('ok', 'friend', 'followup'),
        confirm(ok, moved, 'followup'),
      );
    case 21:
      return track(
        'Group bystander',
        'A guest cannot cancel, edit or approve a plan between other participants.',
        textOnly('/cancel', 'guest', 'prompt'),
        textOnly('move it to ' + clock(later), 'guest'),
        moveDay(),
        textOnly('ok', 'guest', 'followup'),
        confirm(ok, next, 'followup'),
      );
    case 22:
      return track(
        'Typed votes',
        'A yes or typed heart cannot approve a revision or count as a reaction.',
        moveDay(),
        textOnly('yes', 'owner'),
        textOnly('❤️', 'owner', 'followup'),
        confirm(ok, next, 'followup'),
        textOnly('❤️', 'friend', 'prompt'),
      );
    case 23:
      return track(
        'Subject change',
        'An acknowledgment of a different question is insufficient. A direct reply disambiguates it.',
        changeBoth(),
        textOnly('can you send those pictures?'),
        textOnly('ok', 'owner'),
        confirm(ok, both, 'followup'),
      );
    case 24:
      return track(
        'Late approval',
        'After an hour only a direct reply to the current proposal is unambiguous.',
        move(),
        { ...textOnly('okay', 'owner'), at: '2027-01-04T19:00:03.000Z' },
        confirm(ok, moved, 'followup'),
      );
    case 25:
      return track(
        'Two proposals',
        'Only the most recent proposal is eligible for approval.',
        move(),
        changeBoth(),
        textOnly('ok', 'owner', 'f3'),
        textOnly('ok', 'owner', 'm3'),
        confirm(ok, both, 'm4'),
      );
    case 26:
      return track(
        'Owner proposes',
        'The organizer must approve separately even when suggesting the change personally.',
        action('what about ' + days[other] + '?', 'approval', next, 'owner'),
        textOnly('that works for me'),
        confirm(ok, next, 'followup'),
      );
    case 27:
      return track(
        'Conditional ok',
        'A conditional reply and a question are both insufficient approvals.',
        move(),
        textOnly('ok if I get off early', 'owner'),
        textOnly('ok?', 'owner'),
        textOnly('not ok', 'owner'),
      );
    case 28:
      return track(
        'Old prompt',
        'An old prompt can no longer authorize a withdrawal from the replacement plan.',
        changeBoth(),
        confirm(ok, both),
        textOnly('nope', 'friend', 'p2'),
        textOnly('/cancel', 'friend', 'p2'),
        action('/cancel', 'cancelled', both, 'friend', 'prompt'),
      );
    case 29:
      return track(
        'Invalid replacement',
        'A malformed clock must not silently transfer the old clock onto a different day.',
        textOnly('can we do ' + days[other] + ' at 4:65pm instead?'),
        changeBoth(),
        confirm(ok, both),
      );
    case 30:
      return track(
        'Owner withdraws',
        'The account holder can also pause planning before making a final decision.',
        action('I really have to cancel', 'choice', start, 'owner'),
        textOnly('maybe reschedule?'),
        action('just cancel', 'cancelled'),
      );
    case 31:
      return track(
        'Chat opts out',
        'Opt-out takes priority while a change is pending.',
        move(),
        action('stop reminders', 'stop', moved),
      );
    case 32:
      return track(
        'Which plan',
        'Ambiguous commands must leave both active plans intact until a specific one is quoted.',
        textOnly('Can we do yoga Tuesday at 5pm?', 'owner'),
        {
          from: 'friend',
          text: 'absolutely',
          expect: 'confirm',
          count: 2,
          plan: { title: 'Yoga', startsAt: instant(-1, 17 * 60) },
        },
        { from: 'friend', text: 'reschedule', expect: 'quiet', count: 2 },
        { from: 'owner', text: 'just cancel', expect: 'quiet', count: 2 },
        { ...action('/cancel', 'cancelled', start, 'friend', 'p2'), count: 2 },
        {
          from: 'owner',
          text: 'ok',
          expect: 'quiet',
          index: 1,
          count: 2,
          plan: { title: 'Yoga', status: 'confirming' },
        },
      );
    case 33:
      return track(
        'Duplicate approval',
        'An unchanged proposal and a repeated approval should each leave a single pending confirmation.',
        changeBoth(),
        textOnly(days[other] + ' at ' + clock(later) + '?', 'owner'),
        confirm(ok, both, 'followup'),
        textOnly('ok', 'owner'),
      );
    case 34:
      return track(
        'Third party',
        'Someone else moving the same activity cannot alter this plan.',
        textOnly(`My mom has to reschedule her ${activity} to ${days[other]} at ${clock(later)} instead`),
        textOnly('ok', 'owner'),
      );
    case 35: {
      const short = confirm(ok, moved, 'followup');
      short.at = new Date(Date.parse(moved) - 7_200_000).toISOString();
      short.plan!.reminderAt = null;
      return track(
        'Short notice',
        'An approval two hours before the new time must not restore an overdue reminder.',
        move(),
        short,
      );
    }
    case 36:
      return track(
        'Expired proposal',
        'A reply received after the proposed start cannot trigger a late confirmation.',
        move(),
        { ...textOnly('ok', 'owner', 'followup'), at: new Date(Date.parse(moved) + 60_000).toISOString() },
      );
    case 37:
      return track(
        'Split date and clock',
        'The final hour supersedes the intermediate date-only proposal.',
        action('gotta reschedule', 'details'),
        action(days[other], 'approval', next),
        action('at ' + clock(later) + '?', 'approval', both),
        confirm(ok, both),
      );
    case 38:
      return track(
        'Cancel after rescheduling',
        'A final cancellation retires the replacement and its recalculated reminder.',
        moveDay(),
        confirm(ok, next),
        action('I need to cancel', 'choice', next),
        action('cancel it', 'cancelled', next, 'owner', 'followup'),
      );
    case 39:
      return track(
        'Requests for details',
        'Saying ok before proposing a new time cannot accidentally confirm the old one.',
        ask(),
        details(),
        textOnly('ok', 'owner'),
        action(days[other] + ' at ' + clock(later), 'approval', both),
        confirm(ok, both),
      );
  }
  throw new RangeError('Unknown revision path');
}
