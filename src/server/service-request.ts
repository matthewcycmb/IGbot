import { actionInstruction } from './computer-request';

// A direct request for a service outside the dedicated booking flows can
// start a public page inspection. Never turn this classification into a
// form submission or put a customer's reason for visiting into the reply.
type Service = 'appointment' | 'sensitive';

// Checkout accepts a narrower verb than public lookup. A subject, merchant
// and remaining constraints still have to match before looking for a slot.
export const linkedBookingVerb =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|would|will) (?:you|u) )?(?:(?:please|pls) )?(?:book|schedule|reserve) (?:(?:me|us) )?(?:an? )?/;

const booking =
  /^(?:(?:please|pls|plz) )?(?:(?:can|could|would|will) (?:u|you) |(?:i (?:want|need)(?: you)? to|i wanna|i(?:'d| would) like to|help me) )?(?:(?:please|pls|plz) )?(?:book|reserve|schedule|arrange|set up|set me up with|make (?:me )?(?:an? )?(?:appointment|appt)|sign (?:me|us) up for|get (?:me|us) (?:in(?:to)?|an?)) /;
const otherTask =
  /\b(?:remind\w*|cancel|already|never|not|don't|instead of|if|unless|maybe|pretend|example|wait[ -]?list|line[ -]?up|table|dinner|lunch|breakfast|brunch|hotel|airbnb|flight|(?:first|business|economy) class|tickets?|taxi|uber)\b/;
const haircut = /\b(?:hair ?cut|barber|barbershop|hair appointment)\b/;
const healthcare =
  /\b(?:dent(?:al|ist)|orthodontist|teeth cleaning|doctor|dr|gp|medical|clinic|physio(?:therapy|therapist)?|therap(?:ist|y)|counsell?ing|mental health|psychiatrist|psychologist|chiropractor|dermatologist|optometrist|eye exam|blood (?:test|work)|lab test|vaccin(?:e|ation)|check[ -]?up|rmt)\b/;
export function healthcareRequest(value: string) {
  return healthcare.test(value.toLowerCase().replace(/[._/-]+/g, ' '));
}
// These are the only labels passed to public menu matching. Never copy
// user text, appointment notes, names, URLs or a previous turn into a hint.
const labels = [
  'haircut',
  'massage',
  'manicure',
  'pedicure',
  'facial',
  'waxing',
  'lashes',
  'tattoo',
  'piercing',
  'fitness class',
  'yoga class',
  'pilates class',
  'spin class',
  'yoga',
  'pilates',
  'personal training',
  'piano lesson',
  'guitar lesson',
  'driving lesson',
  'swimming lesson',
  'tutoring',
  'dog grooming',
  'oil change',
  'tire change',
  'tire rotation',
  'car wash',
  'car service',
  'car repair',
  'auto repair',
  'studio rental',
  'escape room',
  'bike repair',
  'bike tune up',
] as const;
export function supportedService(value: string) {
  return labels.some((label) => label === value.toLowerCase());
}
type ServiceIntent = { kind: Service; label?: (typeof labels)[number] };
const generic =
  /\b(?:spa|nails?|fitness|gym|workout|spin|personal trainer|class|lesson|tutor|dog groomer|vet(?:erinarian)?)\b/;

export function serviceIntent(text: string): ServiceIntent | undefined {
  const request = actionInstruction(
    text
      .normalize('NFKC')
      .toLowerCase()
      .replaceAll('’', "'")
      .replace(/(?:https?:\/\/|www\.)\S+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/^(?:(?:hey|hi|yo)[, ]+)?(?:@?hugo(?:thedog\.co)?[,!: ]+)?/, ''),
  );
  const match = booking.exec(request);
  if (!match) return;
  // “Book a dentist after lunch” is a visit. “Book lunch after my
  // dentist” belongs to the restaurant flow.
  const subject = request
    .slice(match[0].length)
    .replace(/\b(?:before|after) (?:my )?(?:breakfast|brunch|lunch|dinner|flight)\b/g, '');
  if (otherTask.test(subject)) return;
  if (healthcare.test(subject)) return { kind: 'sensitive' };
  // Keep requests without a link in the dedicated haircut flow.
  const cut = haircut.test(subject);
  if (cut && !/https:\/\//i.test(text)) return;
  const words =
    ' ' +
    subject
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\bhair cut\b/g, 'haircut')
      .replace(/\btyre\b/g, 'tire')
      .replace(/\bbicycle\b/g, 'bike') +
    ' ';
  const matches = labels.filter((label) => words.includes(' ' + label + ' '));
  // "Yoga class" is more specific than "yoga". Two independent services
  // don't identify one menu item, so omit the hint for those requests.
  const [first] = matches;
  if (
    first &&
    matches.every((label) => first === label || first.startsWith(label + ' ')) &&
    !/\b(?:or|instead|either)\b/.test(subject)
  )
    return { kind: 'appointment', label: first };
  if (first || cut || generic.test(subject)) return { kind: 'appointment' };
}

export function serviceRequest(text: string): Service | undefined {
  return serviceIntent(text)?.kind;
}

const ordinary = 'Can you send their public booking link? I’ll check what you need to finish there.';
const sensitive =
  'Can you send just the public booking link? Keep medical and personal details on their site.';

export function servicePrompt(privateVisit: boolean) {
  return privateVisit ? sensitive : ordinary;
}

// Only recognize our own preceding prompt. The caller checks sender, age
// and reply targeting before passing the follow-up link to bookingPageURL.
export function isServicePrompt(prior?: string) {
  return prior === ordinary || prior === sensitive;
}
