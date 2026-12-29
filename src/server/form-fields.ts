import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'chrono-node';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';
import { chatVoice } from './chat-voice';
import {
  validFormValue,
  type FormField,
  type FormSpec,
  type FormValues,
  type inspectForm,
} from './request-form';

export type FormDraft = Awaited<ReturnType<typeof inspectForm>> & {
  spec: FormSpec & { timeZone: string; savedDetailsFor?: 'restaurant' | 'fitness' | 'personal-care' };
  saved?: { revision: string; name: boolean; phone: boolean };
  values: FormValues;
  delivery?: { prompt?: { id: string; text: string } };
  question?: string;
  mobileProof?: { id: string; text: string; source: string };
  snappy?: {
    street: string;
    place?: string;
    engine: string;
    waiting?: number;
    reviewPhone?: true;
    rejectedPhone?: string;
  };
};
const labels: Record<FormField, string> = {
  partySize: 'party size',
  date: 'date',
  time: 'time',
  service: 'service',
  name: 'name',
  phone: 'phone number',
  email: 'email',
};
const counts =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
    ' ',
  );

export function partyCount(s: string, bare = false) {
  const text = s.toLowerCase().trim().replace(/[.!]$/, '');
  const matches = [
    ...text.matchAll(
      /\b(?:for|party of|group of|there(?:'s| are))\s+(\d{1,2}|[a-z]+)\b(?!\s*(?:[ap]\.?m|:|[-–—+]|\/|[.,]\d|hours?|minutes?|to |plus |and ))/g,
    ),
  ].filter((m) => /^\d+$/.test(m[1]) || counts.includes(m[1]));
  if (matches.length > 1 || /\b(?:or|maybe|about|around)\b/.test(text)) return;
  const raw = matches[0]?.[1] ?? (bare ? text.replace(/ (?:of us|people|guests)$/, '') : '');
  const n = /^\d+$/.test(raw) ? Number(raw) : counts.indexOf(raw);
  return n > 0 && n < 100 ? String(n) : undefined;
}

function clock(d: FormDraft, now: string) {
  return Temporal.Instant.from(now).toZonedDateTimeISO(localZone(d.spec.timeZone, now));
}
function inRange(d: FormDraft, key: 'date' | 'time', value: string) {
  return value >= (d[key]?.min ?? value) && value <= (d[key]?.max ?? value);
}

export function validSlot(d: FormDraft, now: string) {
  const { date, time } = d.values;
  if (!date || !time) return !d.fields.includes('date') && !d.fields.includes('time');
  if (!inRange(d, 'date', date) || !inRange(d, 'time', time)) return false;
  try {
    const slot = Temporal.PlainDateTime.from(date + 'T' + time).toZonedDateTime(
      localZone(d.spec.timeZone, date + 'T12:00Z'),
      { disambiguation: 'reject' },
    );
    return slot.epochMilliseconds > Date.parse(now);
  } catch {
    return false;
  }
}

// Bind dates to the venue clock. "7" isn't an unambiguous time, and a
// weekday plus a time in one message shouldn't take two turns to collect.
function schedule(d: FormDraft, text: string, now: string, reply = false): FormValues {
  if (
    !d.fields.includes('date') ||
    /\b(?:or|maybe|except|not|around|between|after|before|later than|earlier than|utc|gmt|[ecmp][ds]?t|bst|cet|ist)\b|\d\/\d/i.test(
      text,
    )
  )
    return {};
  const explicitDate = text.match(/\b\d{4}-\d{1,2}-\d{1,2}\b/)?.[0];
  if (explicitDate && !validFormValue('date', explicitDate)) return {};
  const local = clock(d, now);
  const matches = parse(
    text,
    { instant: new Date(now), timezone: local.offsetNanoseconds / 6e10 },
    { forwardDate: true },
  );
  if (matches.length !== 1 || matches[0].end) return {};
  const { start, text: parsed } = matches[0];
  if (start.isCertain('timezoneOffset')) return {};
  // A reply fragment assigned to a schedule may not hide another value,
  // a condition or a second action that the parser would silently discard.
  if (reply && !/^(?:(?:actually|on|at|for|instead)\s*)*[.!]?$/i.test(text.replace(parsed, '').trim()))
    return {};
  const result: FormValues = {};
  if (start.isCertain('day') || start.isCertain('weekday')) {
    const date = Temporal.PlainDate.from(
      { year: start.get('year')!, month: start.get('month')!, day: start.get('day')! },
      { overflow: 'reject' },
    );
    if (
      Temporal.PlainDate.compare(date, local.toPlainDate()) < 0 ||
      (explicitDate && explicitDate !== date.toString()) ||
      !inRange(d, 'date', date.toString())
    )
      return {};
    result.date = date.toString();
  }
  if (
    start.isCertain('hour') &&
    (start.isCertain('meridiem') || /\b(?:[01]\d|2[0-3]):[0-5]\d\b|\bnoon\b|\bmidnight\b/i.test(parsed))
  ) {
    result.time = Temporal.PlainTime.from({
      hour: start.get('hour')!,
      minute: start.get('minute') ?? 0,
    }).toString({ smallestUnit: 'minute' });
    if (!inRange(d, 'time', result.time)) delete result.time;
  }
  return result;
}

export function missingFields(d: FormDraft) {
  return d.fields.filter((f) => !d.values[f]);
}

export function missingField(d: FormDraft) {
  return d.fields.find((f) => !d.values[f]);
}

function setCount(d: FormDraft, value?: string) {
  const { min, max } = d.partySize ?? { min: 1, max: 99 };
  if (d.fields.includes('partySize') && value && +value >= min && +value <= max) d.values.partySize = value;
}

export function seedFields(d: FormDraft, text: string, now: string) {
  setCount(d, partyCount(text));
  if (d.fields.includes('service') && !d.values.service) {
    const service = /\b(?:book|schedule) (?:me )?(?:an? )?([\p{L} &’'-]{2,50}?) appointment\b/iu
      .exec(text)?.[1]
      ?.trim();
    if (
      service &&
      !/^(a|an|my|me|the|another|new|next|this|that|your|first|us)$/i.test(service) &&
      contact('service', service) &&
      validFormValue('service', service)
    )
      d.values.service = service;
  }
  Object.assign(d.values, schedule(d, text.replace(/https?:\/\/\S+/gi, ' '), now));
  if (d.values.time && d.values.date && !validSlot(d, now)) delete d.values.time;
}

export function correction(d: FormDraft, text: string) {
  const key = /^(?:actually[,]? )?(?:change|edit|fix|update) (?:my |the )?(.+?)[.!]?$/i
    .exec(text)?.[1]
    ?.toLowerCase();
  return d.fields.find(
    (f) =>
      labels[f] === key ||
      f === key ||
      (f === 'phone' && key === 'number') ||
      (f === 'partySize' && key === 'count'),
  );
}

// People often check whether Hugo is still listening without a question
// mark. This can be a whole turn or one part of a multi-field answer.
export function formCheckIn(text: string) {
  const words = text
    .trim()
    .replace(/[,?!.…\s]+/g, ' ')
    .trim();
  return (
    /^\?+$/.test(text.trim()) ||
    /^(?:yo|hi|hello|hey|ping|hugo|any updates?|what['’]?s the status)$/i.test(words) ||
    /^(?:(?:yo|hi|hello|hey|hugo) )?(?:(?:are |r )?(?:u|you) )?(?:still )?(?:there|here|around|online)$/i.test(
      words,
    )
  );
}

// Names and service descriptions are free text. A hesitation, question or
// instruction must never count as the last detail needed to send the form.
function nonAnswer(value: string) {
  const s = value
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[.\s-]+/g, ' ')
    .trim();
  return (
    formCheckIn(value) ||
    /\b(?:yes|yeah|yep|yup|sure|ok|okay|no|nope|nah|skip|whatever|cancel|actually|stop|submit|join|signup|book|reserve|login|account|secret|code|passcode|pin|token|anything|unsure|idk|what|why|how|where|when|who|which|change|send|dont|wait|maybe|later|never|nevermind|nvm|thanks|sorry|please|pls|perhaps|not|pause|confirm|proceed|approve|neither|either|any|whichever|unknown|invalid|tbd)\b/.test(
      s,
    ) ||
    /\b(?:hold (?:on|up|off)|go ahead|do it|one (?:moment|sec|second|minute)|give me|let me|can (?:u|you)|could (?:u|you)|i (?:want|need|think|have|will|cant|should)|im (?:fine|good|ready)|use my|thank you|sounds good|all good|thats fine|no problem|you choose|up to you)\b/.test(
      s,
    ) ||
    /^(?:k|y|n|yea|h+m+|u+h+|u+m+|cool|fine|great|perfect|hello|hey|nothing|none|tomorrow|today|asap)$/.test(
      s,
    )
  );
}

function contact(field: FormField, text: string) {
  if (field === 'email') return text.replace(/^(?:my email(?: address)? is |use )/i, '').replace(/\.$/, '');
  if (field === 'phone') {
    const value = text.replace(/^(?:my (?:phone )?number is |use )/i, '').replace(/[ ().-]/g, '');
    if (/^\d{10}$/.test(value)) return '+1' + value;
    if (/^1\d{10}$/.test(value)) return '+' + value;
    if (/^\+[1-9]\d{7,14}$/.test(value)) return value;
    return;
  }
  const value = field === 'name' ? text.replace(/^(?:my name is |i['’]m |use )/i, '') : text;
  if (privateDetails(value) || value.split(/\s+/).length > 6 || nonAnswer(value)) return;
  return value;
}

// Labels let people answer in any order. A name and a service are both free
// text, so never guess which is which when the form asks for both.
const fieldLabels: Record<string, FormField> = {
  name: 'name',
  'guest name': 'name',
  'full name': 'name',
  email: 'email',
  'email address': 'email',
  phone: 'phone',
  'phone number': 'phone',
  mobile: 'phone',
  'mobile number': 'phone',
  number: 'phone',
  'party size': 'partySize',
  'group size': 'partySize',
  guests: 'partySize',
  date: 'date',
  day: 'date',
  time: 'time',
  service: 'service',
};
const keys = Object.keys(fieldLabels)
  .sort((a, b) => b.length - a.length)
  .join('|');
const prefix = new RegExp('^(?:my )?(' + keys + ')(?:\\s*[:=]\\s*|\\s+is\\s+|\\s+)', 'i');
const nextLabel = new RegExp('(^|\\s+)((?:my )?(?:' + keys + ')\\s*[:=])', 'gi');

function parts(text: string) {
  // Preserve service descriptions like "cut and colour". Also accept
  // adjacent contacts, such as "Casey Vale 604-555-0123".
  return text
    .split(
      /\s*(?:[,;\n]|\s+and\s+(?=(?:my )?(?:name|email|mobile|phone|number|party|service|date|time)\b|\S+@|[+(\d]))\s*/i,
    )
    .flatMap((part) => part.replace(nextLabel, '\n$2').trim().split('\n'))
    .flatMap((part) => {
      if (prefix.test(part)) return part;
      const email = /^(?:(.+?)\s+)?(\S+@\S+)(?:\s+(.+))?$/.exec(part);
      if (email && validFormValue('email', email[2])) return email.slice(1).filter(Boolean);
      const phone = /^(.+?)\s+([+(\d][\d(). -]{7,})$/.exec(part);
      if (phone && /\p{L}/u.test(phone[1]) && contact('phone', phone[2])) return [phone[1], phone[2]];
      return part;
    });
}

// Remove only a recognized party size. The rest must be a valid slot, so
// "for Friday at 5pm" can't turn into a time-only answer.
function splitParty(raw: string) {
  const people = /\b(\d{1,2}|[a-z]+) (?:people|guests|of us)\b/i.exec(raw);
  const count = partyCount(raw, true) ?? (people && partyCount(people[1], true));
  if (!count) return;
  const explicit = [
    ...raw.matchAll(
      /\b(?:for|party of|group of|there(?:'s| are))\s+(\d{1,2}|[a-z]+)(?: (?:people|guests|of us))?\b/gi,
    ),
  ].find((m) => partyCount(m[1], true) === count);
  const part = explicit ?? people;
  return { count, rest: part ? raw.replace(part[0], '').trim() : '' };
}

// Only take missing required details from the current answer. Stage changes
// first so conflicting answers never pick a winner and trigger a submission.
export function answerFields(d: FormDraft, text: string, now: string) {
  if (
    !text.trim() ||
    text.length > 1000 ||
    /\?|\b(?:cancel|stop|wait|or|maybe|not|don['’]?t|unless|if)\b/i.test(text)
  )
    return false;
  const items = parts(text.trim());
  if (items.length > 7) return false;
  const missing = missingFields(d);
  const free = missing.filter((f) => f === 'service' || f === 'name');
  const changes: FormValues = {};
  const seen = new Set<FormField>();
  let clearTime = false;
  let invalid = false;
  for (const item of items) {
    const label = prefix.exec(item);
    let raw = label ? item.slice(label[0].length).trim() : item;
    let field = label ? fieldLabels[label[1].toLowerCase()] : undefined;
    if (!field && raw.includes('@')) field = 'email';
    if (!field && contact('phone', raw)) field = 'phone';
    if (!field && /^i['’]m /i.test(raw)) field = 'name';

    let withCount = false;
    if (!field || field === 'partySize') {
      const party = splitParty(raw);
      if (party || field === 'partySize') {
        if (seen.has('partySize') || d.values.partySize) return false;
        seen.add('partySize');
        setCount({ ...d, values: changes }, party?.count);
        if (!changes.partySize) invalid = true;
        if (!party || /^[.!]?$/.test(party.rest)) continue;
        withCount = true;
        raw = party.rest;
        field = undefined;
      }
    }

    if (!field || field === 'date' || field === 'time') {
      const slot = schedule(d, raw, now, true);
      if (slot.date || slot.time) {
        if ((field && !slot[field]) || (slot.date && changes.date) || (slot.time && changes.time))
          return false;
        if (!(slot.date && missing.includes('date')) && !(slot.time && missing.includes('time')))
          return false;
        // A new date mentioning an unusable time must not reuse an old one.
        if (slot.date && !slot.time && /\b(?:at|am|pm|noon|midnight)\b|\d:\d|\d[ap]m/i.test(raw))
          clearTime = true;
        Object.assign(changes, slot);
        continue;
      }
      if (withCount) return false;
      if (
        field ||
        /[0-9:]/.test(raw) ||
        /\b(?:tomorrow|today|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(
          raw,
        )
      ) {
        invalid = true;
        continue;
      }
    }
    field ??= free.length === 1 ? free[0] : undefined;
    if (!field) {
      invalid = true;
      continue;
    }
    if (seen.has(field) || d.values[field]) return false;
    seen.add(field);
    const value = contact(field, raw);
    if (!value || !validFormValue(field, value)) {
      invalid = true;
      continue;
    }
    if (!d.fields.includes(field)) {
      if (d.snappy) return false;
      continue;
    }
    if (
      field === 'phone' &&
      d.snappy &&
      (!wasMobileNotice(d, d.question ?? '') || !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(value))
    ) {
      invalid = true;
      continue;
    }
    changes[field] = value;
  }
  const values = { ...d.values, ...changes };
  if ((clearTime && !changes.time) || (values.time && values.date && !validSlot({ ...d, values }, now)))
    delete values.time;
  if (invalid && d.fields.every((f) => values[f])) return false;
  if (!missing.some((f) => values[f])) return false;
  d.values = values;
  return true;
}

const displayDay = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
// The controls already contain venue-local wall time. Format those parts
// directly so a worker in another time zone cannot move the booking.
function displaySlot(date: string, time: string, zone?: string) {
  const day = displayDay.format(new Date(date + 'T12:00:00Z'));
  const [hour, minute] = time.split(':');
  const clock = (+hour % 12 || 12) + (minute === '00' ? '' : ':' + minute) + (+hour < 12 ? 'am' : 'pm');
  const city = zone?.split('/').at(-1)?.replaceAll('_', ' ') ?? 'venue local';
  return ' on ' + day + ' at ' + clock + ' (' + city + ' time)';
}

function question(d: FormDraft, field: FormField, retry: boolean) {
  const { label, button } = d.spec;
  const where = button === 'Join waitlist' ? label + '’s waitlist' : label;
  switch (field) {
    case 'email':
      return retry
        ? 'That email looks off. What email should I use?'
        : where + ' needs an email. What’s yours?';
    case 'phone':
      return retry
        ? 'What’s your number with the area code? Include + and the country code outside the US or Canada.'
        : d.values.email || d.values.name
          ? 'They need a phone number too. What’s yours?'
          : where + ' needs a phone number. What’s yours?';
    case 'name':
      return 'What name should I put down for ' + where + '?';
    case 'service':
      return 'Which service do you want at ' + label + '?';
    case 'partySize':
      return (
        (retry && d.partySize
          ? 'They take groups of ' + d.partySize.min + ' to ' + d.partySize.max + '. '
          : '') +
        'How many of you are going to ' +
        label +
        '?'
      );
    case 'date':
      return (
        (retry
          ? 'I can use a future date' +
            (d.date?.min ? ' from ' + d.date.min : '') +
            (d.date?.max ? ' through ' + d.date.max : '') +
            '. '
          : '') +
        'What day works for ' +
        label +
        '?'
      );
    case 'time':
      return retry
        ? 'What time should I try' +
            (d.time?.min ? ' from ' + d.time.min : '') +
            (d.time?.max ? ' to ' + d.time.max : '') +
            '? Use local time with am or pm.'
        : 'What time works for you at ' + label + '?';
  }
}

// Keep the action and the consequence of sharing a number visible before
// submission. The full URLs are available on demand without a preview card.
function mobileNotice(d: FormDraft) {
  const browser = d.snappy!.engine.startsWith('browserbase/') ? ' via Browserbase (US)' : '';
  return (
    'Your number signs you up for Big Way’s waitlist updates + promo texts' +
    browser +
    ' under Snappy’s terms and privacy policy. “Terms” for details.'
  );
}

export function correctionPrompt(d: FormDraft, lastFour: string, invalid: boolean) {
  const reason = invalid
    ? 'Snappy rejected the number ending in ' + lastFour + '.'
    : 'Snappy rejected the request. I used the number ending in ' + lastFour + '.';
  return chatVoice(
    d.spec.label +
      ' for ' +
      d.values.partySize +
      ' · ' +
      reason +
      ' If that’s right, say “link” to finish on Snappy. Otherwise, what’s your correct mobile number?\n\n' +
      mobileNotice(d),
  );
}

function mobileQuestion(d: FormDraft, missing: FormField[], retry: boolean) {
  const { place, waiting } = d.snappy!;
  const branch = place ?? d.spec.label.replace(/^Big Way /, '');
  const intro = d.question
    ? branch + ' · '
    : branch + (d.values.partySize ? ' for ' + d.values.partySize : '') + ', gotcha. ';
  const phone = retry ? '+1 mobile number' : 'mobile number';
  const name = missing.includes('name') ? (missing.includes('partySize') ? 'name, ' : 'name and ') : '';
  const people = missing.includes('partySize')
    ? retry
      ? ', and how many people (1 to ' + (d.partySize?.max ?? 10) + ')'
      : ' and party size'
    : '';
  const queue =
    !d.question && d.values.partySize && waiting !== undefined
      ? 'Live waitlist · ' + waiting + (waiting === 1 ? ' party waiting. ' : ' parties waiting. ')
      : '';
  return intro + 'What’s your ' + name + phone + people + '?\n\n' + queue + mobileNotice(d);
}

function detail(d: FormDraft, field: FormField, retry: boolean) {
  if (retry) {
    if (field === 'partySize' && d.partySize)
      return 'party size (' + d.partySize.min + ' to ' + d.partySize.max + ')';
    if (field === 'date' || field === 'time') {
      const { min, max } = d[field] ?? {};
      if (min || max)
        return (
          field + ' (' + (min && max ? min + ' to ' + max : min ? 'from ' + min : 'through ' + max) + ')'
        );
      if (field === 'time') return 'time (am or pm)';
    }
  }
  return labels[field];
}

// The exact sent message is also compared with the encrypted question
// and with the provider's live history before accepting a mobile reply.
export function wasMobileNotice(d: FormDraft, text: string) {
  const retry = 'mobile number, and how many people (1 to ' + (d.partySize?.max ?? 10) + ')?\n\n';
  return (
    !!d.snappy &&
    (/mobile number(?: and party size)?\?\n\n/.test(text) || text.includes(retry)) &&
    text.endsWith(chatVoice(mobileNotice(d)))
  );
}

export function formPrompt(d: FormDraft, retry = false) {
  const missing = missingFields(d);
  if (d.snappy?.reviewPhone && !missing.length)
    return (
      'Quick check, should I join the waitlist at ' +
      d.spec.label +
      ' for ' +
      d.values.partySize +
      ' with the number ending in ' +
      d.values.phone!.slice(-4) +
      '? Reply “yes” or “change number”.'
    );
  if (d.spec.published && !missing.length) {
    const { label, url, button, publishedZone } = d.spec;
    const { date, time, partySize, service } = d.values;
    const action = {
      'Join waitlist': 'Join the waitlist at ',
      'Sign up': 'Sign up with ',
      'Book appointment': 'Book ' + (service || 'an appointment') + ' at ',
      Reserve: 'Reserve a table at ',
    }[button];
    const details = new Intl.ListFormat('en').format(
      d.fields.filter((f) => f === 'name' || f === 'phone' || f === 'email').map((f) => labels[f]),
    );
    return (
      action +
      label +
      (partySize ? ' for ' + partySize : '') +
      (date && time ? displaySlot(date, time, publishedZone) : '') +
      '? I’ll send your ' +
      details +
      ' to ' +
      new URL(url).hostname +
      '. Works for u?'
    );
  }
  if (d.saved && !missing.length) {
    const { date, time, partySize } = d.values;
    if (!date || !time) throw Error('Missing reservation time');
    const details = d.saved.name && d.saved.phone ? 'name and number' : d.saved.name ? 'name' : 'number';
    const action = d.spec.button === 'Reserve' ? 'a reservation' : 'an appointment';
    return (
      'I can request ' +
      action +
      ' at ' +
      d.spec.label +
      (partySize ? ' for ' + partySize : '') +
      displaySlot(date, time, d.spec.timeZone) +
      '. I’ll send your saved ' +
      details +
      ' to ' +
      new URL(d.spec.url).hostname +
      '. Works for u?'
    );
  }
  if (!missing.length) throw Error('No missing form field');
  const { label, button } = d.spec;
  const where = button === 'Join waitlist' ? label + '’s waitlist' : label;
  if (d.snappy && missing.includes('phone')) return mobileQuestion(d, missing, retry);
  const names = missing.map((f) => detail(d, f, retry));
  const list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
  const prompt =
    missing.length === 1
      ? question(d, missing[0], retry)
      : 'For ' +
        where +
        ', can you send your ' +
        list +
        '?' +
        (missing.includes('name') && missing.includes('service')
          ? ' Please label the name and service.'
          : '');
  if (d.snappy || d.question) return prompt;
  if (d.spec.published)
    return prompt + ' I’ll ask before sending anything to ' + new URL(d.spec.url).hostname + '.';
  if (d.saved) return prompt + ' I’ll check with you before sending it.';
  return (
    prompt +
    ' I’ll send the request to ' +
    new URL(d.spec.url).hostname +
    (missing.length === 1 ? ' as soon as I have that.' : ' once I have all the details.')
  );
}

// Only use this after the provider verifies success. Never repeat a contact
// value or ask for another reply after the request is complete.
export function formSummary(d: FormDraft) {
  const { label, button, timeZone } = d.spec;
  const { partySize, date, time, service } = d.values;
  const lead = {
    'Join waitlist': 'You’re on the waitlist at ',
    'Sign up': 'You’re signed up with ',
    Reserve: 'Your reservation is confirmed at ',
    'Book appointment': 'Your appointment is confirmed at ',
  }[button];
  const slot =
    date && time ? displaySlot(date, time, d.spec.published ? d.spec.publishedZone : timeZone) : '';
  return (
    lead +
    label +
    (service ? ' (' + service + ')' : '') +
    (partySize ? ' for ' + partySize : '') +
    slot +
    '.' +
    (d.snappy ? ' Watch for their text.' : '')
  );
}
