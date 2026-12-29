import { actionInstruction } from './computer-request';
import { partyCount, seedFields, type FormDraft } from './form-fields';
import { linkWindow } from './salon-language';
import { linkedBookingVerb, serviceIntent } from './service-request';

// A page can declare a tool, but cannot interpret a customer's restrictions.
// Consume the whole instruction. Unsupported details such as a particular
// member of staff, a budget or a seating preference keep the action manual.
export function matchPublishedRequest(d: FormDraft, instruction: string, at: string) {
  const { label, button, timeZone } = d.spec;
  const service = serviceIntent(instruction)?.label;
  let rest = actionInstruction(instruction.replace(/https?:\/\/\S+/gi, ' '))
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[!?.]+$/, '')
    .replace(
      /^(?:(?:hey |yo )?@?hugo(?:thedog\.co)?[,! ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:please |pls )?/,
      '',
    );
  const booking = button === 'Book appointment' || button === 'Reserve';
  if (booking) {
    if (!linkedBookingVerb.test(rest + ' ')) return false;
    rest = (rest + ' ').replace(linkedBookingVerb, '').trim();
    if (button === 'Reserve') {
      if (!/^(?:table|dinner|lunch|brunch|reservation)\b/.test(rest)) return false;
      rest = rest.replace(/^(?:table|dinner|lunch|brunch|reservation)\b/, '');
    } else if (service) {
      if (!d.fields.includes('service') || !(rest + ' ').startsWith(service + ' ')) return false;
      rest = rest.slice(service.length).replace(/^ appointment\b/, '');
    } else {
      if (!/^(?:appointment|appt)\b/.test(rest)) return false;
      rest = rest.replace(/^(?:appointment|appt)\b/, '');
    }
  } else {
    const verb =
      button === 'Join waitlist'
        ? /^(?:join|(?:put|add|get) (?:me|us) (?:on|onto|to)) (?:the |a )?(?:wait[ -]?list|queue|line[ -]?up)\b/
        : /^sign (?:me |us )?up\b/;
    if (!verb.test(rest)) return false;
    rest = rest.replace(verb, '');
  }
  const size = partyCount(rest);
  if (size) {
    if (!d.fields.includes('partySize')) return false;
    rest = rest.replace(/\b(?:for|party of|group of) (?:\d{1,2}|[a-z]+)(?: people| guests)?\b/, ' ');
  }
  rest = rest.trim().replace(/\s+/g, ' ');
  const name = ['at ', 'with ', 'for ']
    .map((s) => s + label.toLowerCase())
    .find((s) => rest === s || rest.startsWith(s + ' '));
  if (name) rest = rest.slice(name.length).trim();
  if (rest && (!booking || !linkWindow(rest, at, timeZone))) return false;
  seedFields(d, rest, at);
  if (size) {
    if (+size < (d.partySize?.min ?? 1) || +size > (d.partySize?.max ?? 99)) return false;
    d.values.partySize = size;
  }
  if (service) d.values.service = service;
  return true;
}
