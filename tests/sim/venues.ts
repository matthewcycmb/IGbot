import type { Scenario, Step } from './engine';

const quiet = (text: string, from: Step['from'] = 'friend'): Step => ({ from, text, expect: 'quiet' });
const when = { title: 'Lunch', startsAt: '2027-01-08T22:00:00.000Z', reminderAt: '2027-01-07T22:00:00.000Z' };
const confirm = (text: string, location: string | null, from: Step['from'] = 'friend'): Step => ({
  from,
  text,
  expect: 'confirm',
  plan: { ...when, location, status: 'confirming', yes: [] },
});
const invitation = quiet('Lunch Friday at 3pm?', 'owner');
const lunch = [invitation, confirm('yea', null)];

const booked = [...lunch, confirm('at The Keg', 'The Keg')];
const approval = (text: string, location: string): Step => ({
  from: 'friend',
  text,
  expect: 'approval',
  plan: { ...when, status: 'approving', location, reminderAt: null },
});

export const venues: Scenario[] = [
  {
    id: 'venue-meet-me',
    title: 'An explicit meeting point after the prompt',
    why: 'A direct invitation to meet at a station fills in the missing venue and keeps Friday at three.',
    steps: [...lunch, confirm('meet me at Vancouver City Centre Station', 'Vancouver City Centre Station')],
  },
  {
    id: 'venue-two-stops',
    title: 'Two named stops in the same message',
    why: 'The assistant cannot tell which place is the meeting point when both locations are listed.',
    steps: [...lunch, quiet('let’s meet at Earls and The Keg')],
  },
  {
    id: 'venue-cafe-invite',
    title: 'A named café before the date',
    why: 'The accent and apostrophe in the café name should survive the confirmation.',
    steps: [quiet('Lunch at Café d’Été Friday at 3pm?', 'owner'), confirm('yes', 'Café d’Été')],
  },
  {
    id: 'venue-restaurant-activity',
    title: 'A food word inside a restaurant name',
    why: 'Pizza is part of the venue in this invitation to lunch, so the plan has a single activity.',
    steps: [quiet('Lunch Friday at 3pm at Pizza Hut?', 'owner'), confirm('sure', 'Pizza Hut')],
  },
  {
    id: 'venue-address-ordinal',
    title: 'An address with a numbered cross street',
    why: 'The house number and the street ordinal belong to the address. The meeting stays at three.',
    steps: [
      quiet('Lunch at 1234 West 4th Ave Friday at 3pm?', 'owner'),
      confirm('sounds good', '1234 West 4th Ave'),
    ],
  },
  {
    id: 'venue-split-location',
    title: 'A separate location bubble before agreement',
    why: 'The last two messages from the inviter describe one lunch. An acceptance should send one complete prompt.',
    steps: [invitation, quiet('at Pacific Centre', 'owner'), confirm('yep', 'Pacific Centre')],
  },
  {
    id: 'venue-yes-and-place',
    title: 'An acceptance that includes the restaurant',
    why: 'The friend accepts and fills in the location in the same reply.',
    steps: [invitation, confirm('yes, at Earls', 'Earls')],
  },
  {
    id: 'venue-yes-counteroffer',
    title: 'An acceptance that contradicts the original venue',
    why: 'The two people picked different restaurants, so a yes with a counteroffer leaves the invitation unsettled.',
    steps: [quiet('Lunch at The Keg Friday at 3pm?', 'owner'), quiet('yes at Earls')],
  },
  {
    id: 'venue-numbered-store',
    title: 'The store name contains a digit',
    why: 'A store like 7-Eleven should not be mistaken for a new time.',
    steps: [...lunch, confirm('let’s meet at 7-Eleven', '7-Eleven', 'owner')],
  },
  {
    id: 'venue-nah',
    title: 'A rejected restaurant after a location question',
    why: 'An opening “nah” makes the choice ambiguous, so the assistant should wait for a clear destination.',
    steps: [...lunch, quiet('where should we meet?', 'owner'), quiet('nah The Keg')],
  },
  {
    id: 'venue-address-later',
    title: 'Address supplied in response to a question',
    why: 'A clear street address can answer a recent question about where to meet.',
    steps: [...lunch, quiet('where should we meet?', 'owner'), confirm('123 Main Street', '123 Main Street')],
  },
  {
    id: 'venue-age',
    title: 'A bare name long after a place question',
    why: 'A bare name that appears hours later could concern another conversation, so it needs an explicit meeting cue.',
    steps: [
      ...lunch,
      quiet('where should we meet?', 'owner'),
      { ...quiet('Metrotown'), at: '2027-01-04T21:30:00.000Z' },
    ],
  },
  {
    id: 'venue-choice',
    title: 'Wait for someone to choose between two places',
    why: 'Alternatives are still open until one person picks a specific meeting point.',
    steps: [...lunch, quiet('Earls or Starbucks?', 'owner'), confirm('Starbucks works for me', 'Starbucks')],
  },
  {
    id: 'venue-suggestion-accept',
    title: 'An explicit reply accepts a suggested restaurant',
    why: 'The other participant can confirm a recent suggestion with a quoted reply. Their message selects the place and everyone still needs to react.',
    steps: [
      ...lunch,
      quiet('how about Earls?'),
      { ...confirm('sounds good', 'Earls', 'owner'), replyTo: 'm3' },
    ],
  },
  {
    id: 'venue-suggestion-no',
    title: 'Rejecting a restaurant keeps the original invitation',
    why: 'A reply to the venue suggestion concerns that restaurant alone. The original lunch is still open.',
    steps: [
      ...lunch,
      quiet('how about Earls?'),
      { ...quiet('no', 'owner'), replyTo: 'm3' },
      confirm('let’s do The Keg', 'The Keg', 'owner'),
    ],
  },
  {
    id: 'venue-self-accept',
    title: 'A speaker answers their own suggestion',
    why: 'The proposer cannot turn their own tentative question into agreement by following up with a yes.',
    steps: [...lunch, quiet('how about Metrotown?'), quiet('yes')],
  },
  {
    id: 'venue-quoted-prompt',
    title: 'A bare mall name in a reply to the confirmation',
    why: 'The direct reply connects the named mall to the existing lunch.',
    steps: [...lunch, { ...confirm('Metrotown', 'Metrotown'), replyTo: 'prompt' }],
  },
  {
    id: 'venue-duplicate-case',
    title: 'Repeating a name in another case',
    why: 'A case change should preserve the existing prompt and its reaction target.',
    steps: [...lunch, confirm('at Tim Hortons', 'Tim Hortons'), quiet('AT TIM HORTONS', 'owner')],
  },
  {
    id: 'venue-subject-switch',
    title: 'An affirmative reply after unrelated chatter',
    why: 'The reply answers the newer question about bus tickets and leaves the restaurant undecided.',
    steps: [...lunch, quiet('what about Earls?'), quiet('got your bus ticket?'), quiet('yeah', 'owner')],
  },
  {
    id: 'venue-current-location',
    title: 'Someone is already at a shop',
    why: 'A statement about a person’s current whereabouts gives no instructions for Friday.',
    steps: [
      ...lunch,
      quiet('I’m at the Apple Store right now'),
      quiet('what time does the Apple Store close?', 'owner'),
    ],
  },
  {
    id: 'venue-private-link',
    title: 'A map link after a venue question',
    why: 'Links with sensitive query parameters must stay out of the stored venue and assistant messages.',
    steps: [
      ...lunch,
      quiet('where should we meet?', 'owner'),
      quiet('at https://maps.example.test/spot?token=private'),
    ],
  },
  {
    id: 'venue-mention',
    title: 'A private account handle',
    why: 'An Instagram mention alone cannot be treated as the name of a place.',
    steps: [...lunch, quiet('meet me at @friend_private')],
  },
  {
    id: 'venue-hidden-text',
    title: 'A hidden direction marker in a venue name',
    why: 'A text direction override can disguise what the assistant would publish.',
    steps: [...lunch, quiet('at Starbucks\u202e')],
  },
  {
    id: 'venue-extra-line',
    title: 'An extra line containing a command',
    why: 'A multiline message mixing a venue and a command should neither revise the plan nor cancel it.',
    steps: [...lunch, quiet('at Starbucks\n/cancel lunch')],
  },
  {
    id: 'venue-switch-owner',
    title: 'Replacing a restaurant requires the organizer',
    why: 'The friend’s own OK cannot authorize a replacement. The organizer can approve the revision by replying to the assistant.',
    steps: [
      ...booked,
      approval('switch to Earls', 'Earls'),
      quiet('ok'),
      { ...confirm('ok', 'Earls', 'owner'), replyTo: 'followup' },
    ],
  },
  {
    id: 'venue-request',
    title: 'A change request without a destination',
    why: 'The assistant asks for a new location, then shows the proposed venue to the organizer before requesting hearts.',
    steps: [
      ...booked,
      {
        from: 'friend',
        text: 'can we change the location?',
        expect: 'details',
        plan: { status: 'rescheduling', location: null, reminderAt: null },
      },
      approval('Pacific Centre', 'Pacific Centre'),
      confirm('okay', 'Pacific Centre', 'owner'),
    ],
  },
  {
    id: 'venue-and-time',
    title: 'Moving lunch to a different time and place at once',
    why: 'A later time and a new address are one change. The new reminder follows that time after approval.',
    steps: [
      ...booked,
      {
        from: 'friend',
        text: 'can we do 4pm at 42 Maple Road instead?',
        expect: 'approval',
        plan: { startsAt: '2027-01-08T23:00:00.000Z', location: '42 Maple Road', reminderAt: null },
      },
      {
        from: 'owner',
        text: 'ok',
        expect: 'confirm',
        plan: {
          startsAt: '2027-01-08T23:00:00.000Z',
          location: '42 Maple Road',
          reminderAt: '2027-01-07T23:00:00.000Z',
        },
      },
    ],
  },
  {
    id: 'venue-group-outsider',
    title: 'A bystander suggests an alternate venue',
    why: 'A person outside the original group agreement cannot change the meeting point.',
    group: true,
    steps: [...booked, quiet('let’s meet at Pacific Centre instead', 'guest')],
  },
  {
    id: 'venue-cancel-pending',
    title: 'A cancellation interrupts a venue change',
    why: 'A firm cancellation ends the plan while approval is pending. An old approval reply cannot revive it.',
    steps: [
      ...booked,
      approval('switch to Starbucks', 'Starbucks'),
      { from: 'friend', text: '/cancel lunch', expect: 'cancelled' },
      { ...quiet('ok', 'owner'), replyTo: 'f4' },
    ],
  },
  {
    id: 'venue-change-again',
    title: 'An even newer venue before approval',
    why: 'Only the latest approval request can release the revised confirmation.',
    steps: [
      ...booked,
      approval('switch to Starbucks', 'Starbucks'),
      approval('actually let’s meet at Metrotown', 'Metrotown'),
      { ...quiet('ok', 'owner'), replyTo: 'f4' },
      { ...confirm('ok', 'Metrotown', 'owner'), replyTo: 'followup' },
    ],
  },
];
