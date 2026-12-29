import { actionInstruction } from './computer-request';

// A direct request for a service outside the dedicated booking flows can
// start a public page inspection. Never turn this classification into a
// form submission or put a customer's reason for visiting into the reply.
type Service = 'appointment' | 'sensitive';

const booking =
  /^(?:(?:please|pls|plz) )?(?:(?:can|could|would|will) (?:u|you) |(?:i (?:want|need)(?: you)? to|i wanna|i(?:'d| would) like to|help me) )?(?:(?:please|pls|plz) )?(?:book|reserve|schedule|arrange|set up|set me up with|make (?:me )?(?:an? )?(?:appointment|appt)|sign (?:me|us) up for|get (?:me|us) (?:in(?:to)?|an?)) /;
const otherTask =
  /\b(?:remind\w*|cancel|already|never|not|don't|instead of|if|unless|maybe|pretend|example|wait[ -]?list|line[ -]?up|table|dinner|lunch|breakfast|brunch|hotel|airbnb|flight|(?:first|business|economy) class|tickets?|taxi|uber|hair ?cut|barber|barbershop|hair appointment)\b/;
const healthcare =
  /\b(?:dent(?:al|ist)|orthodontist|teeth cleaning|doctor|dr|gp|medical|clinic|physio(?:therapy|therapist)?|therap(?:ist|y)|counsell?ing|mental health|psychiatrist|psychologist|chiropractor|dermatologist|optometrist|eye exam|blood (?:test|work)|lab test|vaccin(?:e|ation)|check[ -]?up|rmt)\b/;
const service =
  /\b(?:massage|spa|manicure|pedicure|nails?|facial|waxing|lashes|tattoo|piercing|fitness|gym|workout|yoga|pilates|spin|personal train(?:er|ing)|class|lesson|tutor(?:ing)?|dog groom(?:er|ing)|vet(?:erinarian)?|oil change|tire change|car (?:wash|service|repair)|auto repair)\b/;

export function serviceRequest(text: string): Service | undefined {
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
  if (healthcare.test(subject)) return 'sensitive';
  if (service.test(subject)) return 'appointment';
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
