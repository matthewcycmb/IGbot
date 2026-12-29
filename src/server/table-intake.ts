import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';
import { isBigWay } from './big-way';
import { bookingPageURL } from './booking-page';
import { nonTableRequest } from './concierge-routing';
import { partyCount } from './form-fields';
import { guestRequestURL } from './guest-discovery';
import { multipleBookings, suspicious } from './hugo-safety';
import { linkWindow } from './salon-language';

// Only non-contact planning fields. This draft cannot authorize delivery.
// The linked checkout has its own merchant, availability and approval checks.
const safeLink = (url: string) => guestRequestURL('book a table ' + url) === url;
const intake = z.strictObject({
  kind: z.literal('table-intake'),
  question: z.string().min(1).max(180),
  restaurant: z
    .string()
    .regex(/^[\p{L}\d][\p{L}\d &'’.-]{0,75}$/u)
    .optional(),
  party: z.number().int().positive().max(99).optional(),
  day: z.iso.date().optional(),
  time: z
    .string()
    .regex(/^(?:morning|afternoon|evening|night|at (?:noon|midnight|\d{1,2}(?::\d\d)?(?:am|pm)?))$/)
    .optional(),
  url: z.string().max(320).refine(safeLink).optional(),
});
export type TableIntake = z.infer<typeof intake> & { delivery?: never };
export function validTableIntake(d: TableIntake) {
  return intake.safeParse(d).success && !privateDetails(d.restaurant ?? '');
}
type Answer = { text: string; draft?: TableIntake; instruction?: string; url?: string };
const stopped = { text: 'I stopped that request. Nothing booked.' };
const request =
  /^(?:(?:hey|yo|hi)[, ]+)?(?:@?hugo(?:thedog\.co)?[,! ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:book|reserve|make|get) (?:(?:me|us) )?(?:(?:a|the) )?(?:(?:dinner|brunch|lunch|restaurant) )?(?:table|reservation|dinner|brunch|lunch)\b/i;
const excluded =
  /\b(?:if|unless|or|maybe|not|never|instead|don['’]?t|already|cancel|stop|nvm|remind\w*|wait ?list|order|call|pay|deposit|card|credit|hotel|haircut|flight|appointment|menu|password|code|email|phone|number|name is|under my)\b/i;
const dayPattern =
  /\b(?:today|tonight|tomorrow|tmr(?:w)?|(?:next |this )?(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)|\d{4}-\d\d-\d\d)\b/gi;
const hourPattern =
  /\b(?:morning|afternoon|evening|night|noon|midnight|\d{1,2}(?::\d\d)?\s*[ap]m|\d{1,2}:\d\d|at \d{1,2}(?!:|\s*[ap]m))\b/gi;

function ask(d: TableIntake): Answer {
  const missing = [
    !d.url && (d.restaurant ? 'what’s their booking link' : 'which restaurant or booking link'),
    !d.day && !d.time ? 'what day and time' : !d.day ? 'what day' : !d.time && 'what time',
    !d.party && 'how many people',
  ].filter((v): v is string => !!v);
  const list = new Intl.ListFormat('en', { type: 'conjunction' }).format(missing);
  d.question = list[0].toUpperCase() + list.slice(1) + '?';
  return validTableIntake(d) ? { text: d.question, draft: d } : stopped;
}

export function tableIntake(
  text: string,
  now: string,
  zone: string,
  previous?: TableIntake,
): Answer | undefined {
  const abort = previous ? stopped : undefined;
  text = text.trim().replace(/^@hugothedog\.co[,! ]+/i, '');
  if (
    !previous &&
    (!request.test(text) || (/\b(?:make|get)\b/i.test(text) && !/\b(?:table|reservation)\b/i.test(text)))
  )
    return;
  if (
    text.length > 600 ||
    suspicious(text) ||
    privateDetails(text) ||
    multipleBookings(text) ||
    nonTableRequest(text) ||
    isBigWay(text) ||
    (previous && !validTableIntake(previous))
  )
    return abort;
  const link = /https?:\/\/|\bwww\.|\b[\w-]+\.[a-z]{2,}\b/i.test(text);
  const url = link && bookingPageURL(text)?.href;
  // Initial URLs belong to the existing linked flow. Never accept private links.
  if (link && (!previous || !url || !safeLink(url) || (previous.url && previous.url !== url))) return abort;
  let rest = (link ? text.replace(/https:\/\/\S+/i, ' ') : text).trim().replace(/\s+/g, ' ');
  if (previous && /\b(?:no (?:booking )?link|don['’]?t have (?:a |the )?(?:booking )?link)\b/i.test(rest))
    return { text: 'You can reserve directly with the restaurant. Nothing booked yet.' };
  if (excluded.test(rest)) return abort;
  const d: TableIntake = previous ? { ...previous } : { kind: 'table-intake', question: '' };
  if (url) d.url = url;
  rest = rest
    .replace(request, '')
    .replace(/(?:^| )please[.!?]*$/i, '')
    .trim();
  const counts = [
    ...rest.matchAll(
      /\b(?:for|party of|group of) (?:\d{1,2}|[a-z]+)\b(?!\s*(?:[ap]m|:|[-+]))(?: people| guests)?|\b(?:\d{1,2}|[a-z]+) (?:people|guests|of us)\b/gi,
    ),
  ].filter(([value]) => partyCount(value, true));
  if (counts.length > 1) return abort;
  const party = counts[0]?.[0] ?? (!d.party && partyCount(rest, true) ? rest : undefined);
  if (party) {
    d.party = Number(partyCount(party, true));
    rest = rest.replace(party, ' ');
  }
  const days = rest.match(dayPattern);
  if (days && days.length > 1) return abort;
  if (days) {
    const day = days[0].toLowerCase();
    const at = /^(today|tonight)$/.test(day) ? now : linkWindow(day, now, zone)?.from;
    if (!at) return abort;
    d.day = Temporal.Instant.from(at).toZonedDateTimeISO(localZone(zone, at)).toPlainDate().toString();
    if (day === 'tonight' && !d.time) d.time = 'evening';
    rest = rest.replace(days[0], ' ');
  }
  const times = rest.match(hourPattern);
  if (times && times.length > 1) return abort;
  if (times) {
    const clock = times[0].toLowerCase().replace(/\s+/g, '');
    d.time = /^at\d+$/.test(clock)
      ? undefined
      : /^(morning|afternoon|evening|night)$/.test(clock)
        ? clock
        : 'at ' + clock;
    rest = rest.replace(times[0], ' ');
  }
  rest = rest
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.!?]+|[\s,.!?]+$/g, '')
    .replace(/^(?:(?:at|for|on)(?: |$))+|(?: (?:at|for|on))+$/gi, '')
    .trim();
  if (!d.restaurant && /^(?:that|the|a) (?:[\p{L} ]+ )?(?:place|restaurant|spot)(?: |$)/iu.test(rest))
    rest = '';
  if (d.restaurant && /^in [\p{L} ]+$/iu.test(rest) && !/\bin\b/i.test(d.restaurant)) {
    d.restaurant += ' ' + rest;
    rest = '';
  }
  if (rest) {
    if (
      (d.restaurant && rest.toLowerCase() !== d.restaurant.toLowerCase()) ||
      !/\p{L}/u.test(rest) ||
      /\b(?:yes|ok|sure|thanks|nah|no|book|send|my|me|actually|before|after|around)\b/i.test(rest)
    )
      return abort;
    d.restaurant = rest;
  }
  if (d.day && d.time && !linkWindow(d.day + ' ' + d.time, now, zone)) {
    delete d.time;
  }
  if (!d.url || !d.day || !d.time || !d.party) return ask(d);
  const place = d.restaurant ? ' at ' + d.restaurant : '';
  const instruction = 'book a table for ' + d.party + place + ' ' + d.day + ' ' + d.time + ' ' + d.url;
  if (!validTableIntake(d) || guestRequestURL(instruction) !== d.url) return stopped;
  return {
    instruction,
    url: d.url,
    text: 'I couldn’t verify an opening. Nothing booked. You can check here.\n' + d.url,
  };
}
