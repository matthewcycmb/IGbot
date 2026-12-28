import { Temporal } from '@js-temporal/polyfill';
import type { Message, Plan } from '../planner';
import type { Appointment } from './appointment-plan';
import { readPlace } from '../planner/place';
import { hasActivity, proposal } from '../planner/proposal';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';

// Keep the title bounded. Each message must describe a single plan or
// supply a specific detail in an ongoing exchange.
const topic =
  /(?:breakfast|brunch|lunch|dinner|supper|drinks|coffee)(?: reservation| table)?|meeting|haircut|(?:hair|nail) appointment|bowling|karaoke|escape room|(?:tennis|pickleball)(?: court)?|appointment|appt|reservation|table|booking/
    .source;
const active = new RegExp(
  `^(?:(?:i|we)(?:'ve| have)? )?(?:just |already )?(booked|reserved|made|scheduled)(?: |$)(?:us )?(?:in )?(?:(?:a |an |our |the )?(${topic})(?: |$))?(.*)$`,
  'i',
);
const passive = new RegExp(
  `^(?:our |the )?(${topic})( at .+?)?(?: is|'s| has been)? (?:booked|confirmed|scheduled|reserved)(?: |$)(.*)$`,
  'i',
);

function report(source: string) {
  const direct = active.exec(source);
  if (direct) {
    const [, verb, name, rest] = direct;
    if (/^made$/i.test(verb) && !/\b(?:reservation|appointment|appt|booking)$/i.test(name)) return;
    if (/^scheduled$/i.test(verb) && !name) return;
    return { name, rest };
  }
  const status = passive.exec(source);
  if (status) return { name: status[1], rest: ((status[2] ?? '') + ' ' + status[3]).trim() };
}

const weekday =
  /mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?/
    .source;
const namedDate =
  /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?(?: \d{4})?/
    .source;
const day = String.raw`(?:today|tonight|tomorrow|(?:this |next )?(?:${weekday})(?: ${namedDate})?|${namedDate}|\d{4}-\d{2}-\d{2})`;
const clock = /(?:noon|midnight|(?:0?[1-9]|1[0-2])(?::[0-5]\d)? ?[ap]m|(?:0\d|1[3-9]|2[0-3]):[0-5]\d)/.source;
const explicitDate = new RegExp(namedDate, 'i');

function venue(raw: string) {
  if (!raw) return;
  if (/^(?:(?:at|@) )?big ?way(?: hot ?pot)?$/i.test(raw)) return raw.replace(/^(?:at|@) /i, '');
  const place = readPlace(raw, 'answer');
  if (!place || place.rest) return;
  // readPlace also understands conversational changes, e.g. "Earls instead".
  // A completed booking must account for every word outside the time slot.
  if (raw.replace(/^(?:at|@) /i, '') !== place.location) return;
  // Avoid copying addresses, contact names or booking metadata into a pinned card.
  if (
    /^\d|\b(?:dr|doctor|clinic|hospital|dent\w*|medical|health|therap\w*|pharmacy|under|with(?:out)?|private|house|code)\b/i.test(
      place.location,
    ) ||
    /\b(?:pending|wait(?:ing|list)?|unless|tentative\w*|unconfirmed|cancel\w*|booked|reserved|confirmed|postponed|nvm|hold|backup|hopefully|joking|kidding|jk|unavailable|unknown|didn't)\b/i.test(
      place.location,
    ) ||
    /\b(?:[epmc][sd]?t|gmt|utc|cest|cet|bst|ist|aest|jst|kst|pht|hkt|sgt)\b/i.test(place.location)
  )
    return;
  if (!/^(?:at |@ )/i.test(raw) && !readPlace(raw.toLowerCase(), 'answer')) return;
  return place.location;
}

function normalizeReport(text: string) {
  return text
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/(?:[.! ]|🎉|✅)+$/u, '')
    .replace(/^(?:(?:hey|ok|okay|guys|everyone)[, ]+){1,2}/i, '')
    .replace(/\b(booked|confirmed|reserved|scheduled): /i, '$1 ')
    .replace(/[, ]+/g, ' ')
    .replace(/\breservations\b/i, 'reservation')
    .replace(/\b(?:tmr|tmrw|tmw|tmmrw)\b/gi, 'tomorrow')
    .replace(/([ap])\.m\.?(?!\w)/gi, '$1m')
    .replace(/@ *(?=\d)/g, 'at ')
    .replace(/\breso\b/i, 'reservation')
    .replace(
      /^(?:(?:we|i) )?(?:just )?(?:got|secured|snagged) (?:us )?(?=(?:(?:a|our|the) )?(?:table|reservation)\b)/i,
      'booked ',
    )
    .replace(/^(?:we're|we are|it is|it's|we're all|it's all|all) (?:booked|reserved)\b/i, 'booked')
    .replace(/^(?:(?:we|i) )?(?:just )?(booked|reserved) (?:it|that)(?= |$)/i, '$1');
}

function bookingTitle(value?: string) {
  const name = (value ?? 'reservation').toLowerCase().replace(/ (?:reservation|table)$/, '');
  return /^(table|booking)$/.test(name)
    ? 'Reservation'
    : name === 'appt'
      ? 'Appointment'
      : name[0].toUpperCase() + name.slice(1);
}

function withoutParty(text: string) {
  return text
    .replace(
      /\bfor (?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten)(?: people| guests)?(?= (?![ap]m\b)|$)/i,
      '',
    )
    .replace(/ +/g, ' ')
    .trim();
}

const bookingSignal = /\b(?:booked|reserved|made|scheduled|confirmed|got|secured|snagged)\b/i;
function unsafe(text: string) {
  return text.length > 240 || /[\p{Cc}\p{Cf}"“”<>/\\#]|@\p{L}|https?:/iu.test(text) || privateDetails(text);
}

export function bookedAppointment(
  text: string,
  at: string,
  timeZone: string,
): { title: string; startsAt: string; location?: string } | undefined {
  if (!bookingSignal.test(text) || text.includes('?')) return;
  const part = readPart(text);
  return part && completeBooking(part, at, timeZone);
}

function completeBooking(part: Part, at: string, timeZone: string) {
  if (!part.booked || !part.date || !part.time || !(part.location || part.title)) return;
  const startsAt = resolveSlot(part.date + ' at ' + part.time, at, timeZone);
  if (startsAt)
    return {
      title: part.title ?? 'Reservation',
      startsAt,
      ...(part.location && { location: part.location }),
    };
}

function resolveSlot(slotText: string, at: string, timeZone: string) {
  // A neutral activity reuses the planner's local date, calendar and DST checks
  // without guessing an am/pm from a meal name.
  const parsed = proposal({ id: '', senderId: '', text: 'meeting ' + slotText, at }, timeZone);
  if (!parsed) return;
  const { startsAt } = parsed;
  if (!/\b(?:next|\d{4})\b/i.test(slotText)) {
    // Chrono can roll a past weekday into next week or a past date into next year.
    const today = Temporal.Instant.from(at).toZonedDateTimeISO(localZone(timeZone, at)).toPlainDate();
    const date = Temporal.Instant.from(startsAt)
      .toZonedDateTimeISO(localZone(timeZone, startsAt))
      .toPlainDate();
    const days = today.until(date).days;
    if (days > 180 || (days === 7 && !explicitDate.test(slotText))) return;
  }
  return startsAt;
}

const datePart = new RegExp(`(?:^| )(?:(?:on|for) )?(${day})(?= |$)`, 'i');
const clockPart = new RegExp(`(?:^| )(?:(?:at|for) )?(${clock})(?= |$)`, 'i');
const subject = new RegExp(
  `(?:^| )(?:for )?(${topic}|sushi|ramen|pizza|boba|tacos|movies?|hiking|gym)(?= |$)`,
  'i',
);
const accepted =
  /^(?:(?:ye+a+h*|okay|ok|yep|yes) )?(?:ye+a+h*|yes+|yep+|yup+|ok+(?:ay)?|bet|sure|(?:that )?sounds (?:good+|great|perfect|like a plan)|(?:that )?works(?: for me)?|(?:i'?m |i am )?(?:in|down)|let'?s (?:go|do it)|perfect|deal|locked in|let'?s lock it in|see (?:you|u) (?:there|then)|count me in|for sure)$/i;
const detailQuestion =
  /^(?:and )?(?:what (?:time|day|date|place)|which day|where|when)(?: (?:are we (?:going|meeting)|is it|exactly))?$/i;
const agreementSuffix = / (?:works(?: for me)?|sounds (?:good|great)|it is)$/i;

type Part = {
  detailQuestion?: true;
  booked?: boolean;
  yes?: boolean;
  title?: string;
  date?: string;
  time?: string;
  location?: string;
};

// Every word must have a role in this plan. An unrelated question or an
// uncertain alternative ends the thread, even when a later "yes" is clear.
function readPart(text: string): Part | undefined {
  if (unsafe(text)) return;
  const question = text.includes('?');
  const source = normalizeReport(text).replace(/\?+$/, '').trim();
  if (!source || source.includes('?')) return;
  if (detailQuestion.test(source)) return { detailQuestion: true };
  if (!question && accepted.test(source)) return { yes: true };
  const booking = report(source);
  if (question && booking) return;
  let body = booking ? withoutParty(booking.rest) : source;
  const yes = !question && !booking && agreementSuffix.test(body);
  body = body
    .replace(agreementSuffix, '')
    .replace(
      /^(?:what about|how about|let'?s (?:do|go to)|(?:wanna|want to|can we|should we|let'?s)(?: (?:grab|have|do|get|go for))?) +/i,
      '',
    );
  const title = booking ? booking.name : subject.exec(body)?.[1];
  if (!booking && title) body = body.replace(subject, ' ').trim();
  const date = datePart.exec(body)?.[1];
  if (date) body = body.replace(datePart, ' ').trim();
  const time = clockPart.exec(body)?.[1];
  if (time) body = body.replace(clockPart, ' ').trim();
  body = body.replace(/^meet(?: up)? at /i, 'at ').replace(/ +/g, ' ');
  const location = venue(body);
  if (body && !location) return;
  if (!booking && !date && !time && !location && !title) return;
  return { booked: !!booking, yes, title: title && bookingTitle(title), date, time, location };
}

export function groupAppointment(
  history: Message[],
  timeZone: string,
  plans: Plan[],
): Appointment | undefined {
  const last = history.at(-1);
  if (!last || last.senderId === 'owner' || last.privateForm || last.voiceKey) return;
  if (last.text.includes('?') || (history.length < 2 && !bookingSignal.test(last.text))) return;
  const final = readPart(last.text);
  if (!final || !(final.booked || final.yes || final.time || final.date)) return;
  const direct = completeBooking(final, last.at, timeZone);
  if (direct) return { ...direct, timeZone, requester: last.senderId, sources: [last.id] };
  if (history.length < 2) return;
  // No provider lookup or AI call. Limit relative dates to the message
  // that supplied the day, even when the conversation crosses midnight.
  const participants = new Set<string>();
  const turns: Message[] = [];
  let reporter: string | undefined;
  let dateAt: string | undefined,
    date: string | undefined,
    time: string | undefined,
    location: string | undefined,
    title: string | undefined;
  let lastSpeaker: string | undefined;
  for (const m of history.slice(-8).reverse()) {
    const age = Date.parse(last.at) - Date.parse(m.at);
    if (age < 0 || age > 15 * 60_000 || m.privateForm || m.voiceKey) break;
    if (m.senderId === 'owner') {
      // Hugo's own question is never a source. A fresh booking update
      // can replace a just-created meetup using the original user turns.
      if (
        final.booked &&
        plans.some(
          (p) =>
            p.bot &&
            p.group &&
            !p.appointment &&
            p.promptId === m.id &&
            p.participants.includes(last.senderId),
        )
      )
        continue;
      break;
    }
    const part = m === last ? final : readPart(m.text);
    if (!part) break;
    // “What time?” followed by “yes” never resolves the time.
    if (turns.length === 1 && final.yes && part.detailQuestion) return;
    if (!part.detailQuestion) participants.add(m.senderId);
    if (part.booked) {
      if (reporter) return;
      reporter = m.senderId;
    }
    if (m !== last && (part.title || part.date || part.time || part.location)) lastSpeaker ??= m.senderId;
    if (
      (date && part.date && date.toLowerCase() !== part.date.toLowerCase()) ||
      (time && part.time && time.toLowerCase() !== part.time.toLowerCase()) ||
      (location && part.location && location.toLowerCase() !== part.location.toLowerCase())
    )
      return;
    if (part.title) {
      if (!title || title === 'Reservation') title = part.title;
      else if (title !== part.title && part.title !== 'Reservation') return;
    }
    if (part.date && !date) dateAt = m.at;
    date ??= part.date;
    time ??= part.time;
    location ??= part.location;
    turns.unshift(m);
  }
  if (!date || !dateAt || !time || (!location && !title) || turns.length < 2) return;
  const sources = turns.map((m) => m.id);
  if (turns.some((m, i) => m.replyTo && !sources.slice(0, i).includes(m.replyTo))) return;
  if (!reporter) {
    // A single invitation and reply already have a dedicated planner.
    // Contextual agreements require a separate person to accept the details.
    if (
      !final.yes ||
      !lastSpeaker ||
      lastSpeaker === last.senderId ||
      participants.size !== 2 ||
      (turns.length === 2 && hasActivity(turns[0].text) && !final.time && !final.date && !final.location) ||
      plans.some((p) => p.evidence.some((id) => sources.includes(id)))
    )
      return;
  } else if (!final.booked && !final.yes && last.senderId !== reporter) return;
  const startsAt = resolveSlot(date + ' at ' + time, dateAt, timeZone);
  if (!startsAt || Date.parse(startsAt) <= Date.parse(last.at)) return;
  const requester = reporter ?? lastSpeaker;
  if (!requester) return;
  const partner = participants.size === 2 ? [...participants].find((id) => id !== requester) : undefined;
  return {
    title: title ?? (reporter ? 'Reservation' : 'Meetup'),
    location,
    startsAt,
    timeZone,
    requester,
    partner,
    sources,
  };
}
