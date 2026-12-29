import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'chrono-node';
import { localZone } from '../zone';
import { appointmentInstant } from './appointment-plan';
import { localHaircuts } from './local-booking-places';
import { areaReply } from './bot-location';
import { answerFields, formCheckIn, type FormDraft } from './form-fields';
import { multipleBookings, suspicious } from './hugo-safety';
import type { SalonContact, SalonWindow } from './salon-types';

type Context = {
  expect?: 'preference' | 'area' | 'contact' | 'confirm';
  window?: SalonWindow;
};
type Turn = Partial<SalonContact> & {
  window?: SalonWindow;
  area?: string;
  barber?: string;
  nearby?: boolean;
  checkCalendar?: boolean;
  addCalendar?: boolean;
  confirm?: boolean;
  cancel?: boolean;
  timeIssue?: boolean;
};

const clean = (text: string) =>
  text
    .normalize('NFKC')
    .replaceAll('’', "'")
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:hey|hi|yo|ok)[, ]+)?@?hugo(?:thedog\.co)?[,!: ]+/i, '');
const link = /(?:https?:|www\.|\b[\w-]+\.[a-z]{2,}\b)/i;
const stop =
  /\b(?:cancel|stop|never ?mind|nvm|forget it|call it off|scratch that|changed my mind|(?:don'?t|do not) (?:book|schedule|reserve|do it|submit))\b/i;
const request =
  /^(?:(?:please|pls|plz) )?(?:(?:can|could|would|will) (?:you|u) |i (?:want|need) (?:you )?to |i(?:'d| would) like to )?(?:(?:please|pls|plz) )?(?:book|schedule|reserve|arrange|set up|make (?:me )?an? appointment) /i;
const service =
  /^(?:me )?(?:in )?(?:(?:an? )?(?:appointment|appt|slot|spot) )?(?:(?:for|with|at) )?(?:(?:a|the|my|another|men's|women's|kids'|nearby|local|regular|basic|standard|quick) ){0,3}(?:hair ?cut|barber|barbershop|hair appointment)\b/i;

export const combinedCut = (text: string) =>
  request.test(clean(text)) &&
  /\b(?:hair ?cut|barber|hair appointment)\b/i.test(text) &&
  /\b(?:massage|facial|nails?|manicure|pedicure|shave|beard|highlights|balayage|waxing|dye|colou?r|perms?)\b/i.test(
    text,
  );

// Route only a direct request for one cut. A link belongs to the existing
// form flow, and a reminder, recommendation or quote isn't a booking.
export function haircutRequest(text: string) {
  const s = clean(text);
  return (
    s.length <= 500 &&
    !link.test(s) &&
    !stop.test(s) &&
    !multipleBookings(s) &&
    !combinedCut(s) &&
    !suspicious(s) &&
    !/\b(?:remind\w*|never|not|don'?t|already|instead of|if|maybe|unsubscribe|or|table|flight|hotel|waitlist|dog|pet|for (?:us|two|[2-9] people))\b/i.test(
      s,
    ) &&
    request.test(s) &&
    service.test(s.replace(request, ''))
  );
}

function calendar(text: string, turn: Turn) {
  // Never infer a calendar write from a request to check availability.
  return text.replace(
    /(?:^|[,;.] *| (?:and|also|then) )(?:(?:can|could|would) (?:you|u) )?(?:(?:also|please) )?((?:don'?t|do not|never) )?(check|look at|use|add|save|put|sync)(?: (?:it|this|that|the appointment|the booking))?(?: (?:to|on|in|with))? (?:my |the )?(?:google )?calendar\b(?: first| too| for availability)?/gi,
    (_, negative, verb: string) => {
      if (/^(?:check|look at|use)$/i.test(verb)) turn.checkCalendar = !negative;
      else turn.addCalendar = !negative;
      return ' ';
    },
  );
}

const periods = {
  morning: [8, 12],
  afternoon: [12, 17],
  evening: [17, 21],
  night: [17, 21],
  tonight: [17, 21],
};

// Parse relative dates on a synthetic local clock. Only the selected wall
// time is converted back to UTC. A clock change can skip or repeat an hour.
function schedule(text: string, now: string, zone: string, previous?: SalonWindow) {
  const dayOf = (at: string) => Temporal.Instant.from(at).toZonedDateTimeISO(localZone(zone, at));
  const local = dayOf(now);
  const instant = new Date(local.toPlainDateTime().toString() + 'Z');
  const input = text
    .replace(/\b(?:tmr|tmrw|tmmr|tmmrw|tmw)\b/gi, 'tomorrow')
    .replace(/\bbetween (\d{1,2}(?::\d\d)?\s*(?:am|pm)?) and (?=\d)/gi, 'from $1 to ');
  const hits = parse(input, { instant, timezone: 0 }, { forwardDate: true });
  const part = input.toLowerCase().match(/\b(?:morning|afternoon|evening|tonight|night)\b/g) ?? [];
  const days = hits.filter(({ start }) => start.isCertain('day') || start.isCertain('weekday'));
  const clocks = hits.filter(({ start }) => start.isCertain('hour'));
  if (!hits.length && !part.length && !/\b(?:weekend|week|yesterday|today|tomorrow|at \d+)\b/i.test(input))
    return { rest: text };
  if (
    days.length > 1 ||
    clocks.length > 1 ||
    part.length > 1 ||
    (!days.length && !clocks.length && !part.length) ||
    hits.some(({ start }) => start.isCertain('timezoneOffset')) ||
    /\b(?:weekends?|weeks?|or|except|not|maybe|utc|gmt|[ecmp][ds]?t)\b|\d\/\d/i.test(input)
  )
    return;
  const day = days[0]?.start;
  const date = day
    ? Temporal.PlainDate.from({ year: day.get('year')!, month: day.get('month')!, day: day.get('day')! })
    : /\b(?:tonight|this (?:morning|afternoon|evening))\b/i.test(input)
      ? local.toPlainDate()
      : previous
        ? dayOf(previous.from).toPlainDate()
        : undefined;
  if (!date || (day?.isCertain('weekday') && date.dayOfWeek % 7 !== day.get('weekday'))) return;
  let rest = input;
  for (const hit of hits.reverse()) {
    const prefix = rest
      .slice(0, hit.index)
      .replace(/\b(?:on|at|for|from|around|after|before|in the)\s*$/i, '');
    rest = prefix + ' ' + rest.slice(hit.index + hit.text.length);
  }
  // Chrono may parse the day but leave an invalid or ambiguous time behind.
  if (/\d|\b(?:later|earlier|after|before|between|except|until|half past|quarter past|o'clock)\b/i.test(rest))
    return;
  const [lo, hi] = periods[part[0] as keyof typeof periods] ?? [8, 21];
  let from = lo * 60;
  let until = hi * 60;
  if (clocks.length) {
    const { start, end, text: parsed } = clocks[0];
    const minutes = (t: typeof start) => t.get('hour')! * 60 + (t.get('minute') ?? 0);
    if (
      !start.isCertain('meridiem') &&
      !part.length &&
      !/\b(?:noon|midnight|[01]\d:\d\d)\b/i.test(parsed) &&
      !end?.isCertain('meridiem')
    )
      return;
    const t = minutes(start);
    if (part.length && (t < from || t >= until)) return;
    if (end) {
      if (
        !end.isCertain('hour') ||
        !end.isCertain('meridiem') ||
        end.date().toISOString().slice(0, 10) !== start.date().toISOString().slice(0, 10)
      )
        return;
      from = t;
      until = minutes(end);
    } else if (/\bafter\b/i.test(input)) from = t + 1;
    else if (/\bbefore\b/i.test(input)) until = t;
    else {
      const slack = /\baround (?:\d|noon)/i.test(input) ? 30 : 0;
      from = t - slack;
      until = t + slack + 1;
    }
  } else if (hits.some((hit) => hit.end)) return;
  const at = (minutes: number) => {
    const wall = date.toPlainDateTime().add({ minutes });
    return appointmentInstant(wall.toPlainDate().toString(), wall.toPlainTime().toString(), zone);
  };
  const start = at(from),
    end = at(until);
  if (!start || !end || from >= until || from < 0 || until > 1440 || Date.parse(end) <= Date.parse(now))
    return;
  return {
    rest,
    window: { from: new Date(Math.max(Date.parse(start), Date.parse(now))).toISOString(), until: end },
  };
}

function preference(text: string, expect: Context['expect'], turn: Turn) {
  const s = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[, .?!]+$/, '')
    .replace(/(?:^| )(?:please|pls|instead)$/i, '');
  if (
    /\b(?:near ?by|close by|near (?:me|here)|close to me|around here|any barber|no specific barber|no preference|anywhere|anyone|wherever|whatever works)\b/i.test(
      s,
    )
  )
    turn.nearby = true;
  // "in" can be part of the shop's name. Resolve a full known
  // suffix before interpreting its words as location prepositions.
  const suffix = /\b(?:at|with|barber:|barber is|i prefer) (.+)$/i.exec(s);
  const complete = suffix?.[1] ?? (expect === 'preference' ? s : '');
  const exact = complete && localHaircuts(complete);
  if (
    exact &&
    exact.length === 1 &&
    !/\b(?:near|in|around|close to) /i.test(s.slice(0, suffix?.index ?? 0))
  ) {
    turn.barber = exact[0].name;
    if (complete.toLowerCase().endsWith(' ' + exact[0].area.toLowerCase())) turn.area = exact[0].area;
    return;
  }
  const location = /\b(?:in|near|around|close to) (?!for |me\b|here\b)(.+?)(?= with |$)/i.exec(s);
  const shop =
    /\b(?:at|with|barber:|barber is|i prefer) (?:barber )?(.+?)(?= (?:near|in|around|close to) |$)/i.exec(s);
  const valid = (v: string) =>
    /^[\p{L}][\p{L}\p{M} &’'-]{0,59}$/u.test(v) &&
    !/\b(?:book|schedule|i|you|my|this|that|yes|no|ok|okay|maybe|please|what|how|why|where|who|when|any|anyone|anywhere|somewhere|choose|go ahead|anytime|later|today|tomorrow|haircut|phone|name|email|password|calendar|home|work|address|or|not|thanks|either|works|make it|do it|whatever|idk)\b/i.test(
      v,
    ) &&
    !formCheckIn(v);
  if (location && valid(location[1])) turn.area = areaReply(location[1]) ?? location[1];
  // Only treat a bare shop + area reply or a punctuated name as a
  // preference when it identifies a known branch. Never drop a place
  // constraint and silently default to another nearby shop.
  const named =
    shop?.[1] ?? (expect === 'preference' ? s.split(/ (?:near|in|around|close to) /i)[0] : undefined);
  if (named && localHaircuts(named).length && !/^(?:barber|hair ?cut|hair salon)$/i.test(named))
    turn.barber = named;
  else if (shop && valid(shop[1])) turn.barber = shop[1];
  if (!turn.nearby && !location && !shop && (expect === 'area' || expect === 'preference') && valid(s)) {
    const area = areaReply(s);
    if (area || expect === 'area' || /\b(?:centre|center|mall|downtown|station)\b/i.test(s))
      turn.area = area ?? s;
    else turn.barber = s;
  }
}

function contact(text: string, now: string, timeZone: string) {
  const details = text.replace(/^(?:yes|yeah|sure|ok|okay)[, ]+/i, '');
  const fields: FormDraft = {
    spec: { label: 'Haircut', url: '', button: 'Book appointment', timeZone },
    fingerprint: '',
    fields: ['name', 'phone'],
    values: {},
  };
  if (!answerFields(fields, details, now)) return;
  const { name, phone } = fields.values;
  // A normal form can keep a partial answer. Here even one field may
  // complete a booking, so every word must belong to the contact answer.
  if (
    !name &&
    !/^(?:(?:(?:my )?(?:phone|mobile|number)(?: number)?(?: is)?[:=]?|use) *)?\+?[\d(). -]+$/i.test(details)
  )
    return;
  if (!phone && /[,;\d]/.test(details)) return;
  if (
    name &&
    /\b(?:i|you|my|we|can|try|tell|there|another|different|somewhere|someone|price|cost|me|that|it|the|just|what|kidding|after|before|later|earlier|slot|time|day|week|weekend|tonight|morning|afternoon|evening|night|nearby)\b/i.test(
      name,
    )
  )
    return;
  return fields.values;
}

export function cancelHaircut(text: string) {
  const input = clean(text);
  return (
    /^(?:hold off|hold on|pause|not now|maybe later|(?:no|nope|nah)(?:,? (?:thanks|thank you))?)[.! ]*$/i.test(
      input,
    ) ||
    (stop.test(input) && !/\b(?:(?:don'?t|not)(?: want to)?|can i|how (?:can|do) i) cancel\b/i.test(input))
  );
}

export function acceptsBooking(text: string) {
  return /^(?:(?:yes|yep|yup|yea|yeah|sure|ok|okay)(?:,? (?:please|pls|book it|sounds good))?|sounds good|works for me|go ahead|book it)[.!]*$/i.test(
    clean(text),
  );
}

export function parseSalonTurn(text: string, now: string, timeZone: string, context: Context = {}): Turn {
  const input = clean(text);
  if (cancelHaircut(input)) return { cancel: true };
  if (!input || input.length > 500 || link.test(input) || suspicious(input) || multipleBookings(input))
    return {};
  const turn: Turn = {};
  const instruction = calendar(input, turn).trim();
  // Only a complete standalone affirmative can accept a delivered offer.
  // Calendar instructions may accompany it, corrections and questions may not.
  if (context.expect === 'confirm' && turn.checkCalendar === undefined && acceptsBooking(instruction))
    return { ...turn, confirm: true };
  const body = instruction.replace(/^(?:(?:actually|sorry|make it|change (?:it|that) to)[, ]+)+/i, '');
  if (
    !body ||
    /\b(?:don'?t|never|not|maybe|wait|unless|if|cancel|hold off|hold on|hold up|pause)\b/i.test(body)
  )
    return turn;

  // Only collect contact details after Hugo has shown a slot and requested
  // them. Reuse form validation, including mixed answers and non-answers.
  if (
    context.expect === 'contact' &&
    !/\b(?:at|in|with|near|instead|calendar|haircut|barber|or)\b/i.test(body)
  ) {
    const answer = contact(body, now, timeZone);
    if (answer) return { ...turn, ...answer };
  }
  // Keep this particular shop's number out of date/time parsing without
  // admitting arbitrary numbers (phone numbers, prices) as shop names.
  const when = schedule(body.replace(/\b100\s*stars\b/gi, 'hundred stars'), now, timeZone, context.window);
  if (!when) return { ...turn, timeIssue: true };
  if (when.window) turn.window = when.window;
  preference(when.rest, context.expect, turn);
  if (turn.barber && /^hundred stars(?: barber(?: ?shop)?(?: & salon)?)?$/i.test(turn.barber))
    turn.barber = '100 Stars';
  return turn;
}

// A link already identifies the provider. Unparsed constraints cannot be
// thrown away by the scheduling parser on the way to checkout.
export function linkWindow(text: string, now: string, zone: string, previous?: SalonWindow) {
  const value = schedule(
    clean(text).replace(/^(?:actually[, ]+|make it |change it to )/i, ''),
    now,
    zone,
    previous,
  );
  if (
    !value?.window ||
    value.rest
      .replace(
        /\b(?:on|at|in|the|for|please|pls|instead|morning|afternoon|evening|tonight|night|this)\b/gi,
        '',
      )
      .replace(/[\s,.!]/g, '')
  )
    return;
  return value.window;
}
