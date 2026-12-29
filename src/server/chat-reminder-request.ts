import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'chrono-node';
import { hasActivity, isDateCue } from '../planner/proposal';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';
import { appointmentInstant } from './appointment-plan';

export type ChatReminderRequest =
  | { kind: 'ask'; text: string; missingTime?: boolean }
  | { kind: 'schedule'; target: string; task: string; cue?: 'about' | 'to'; dueAt: string };

const when = (text = 'what time should i remind you? include am or pm.') =>
  ({ kind: 'ask', text, missingTime: true }) as const;

const normalize = (s: string) =>
  s
    .replace(/\b(?:tmr|tmrw|tmmr|tmmrw|tmw)\b/gi, 'tomorrow')
    .replace(/\b(today|tomorrow|tonight) (\d{1,2})(?= +to\b|$)/gi, '$1 at $2')
    .replace(/(\d)\s*secs?\b/gi, '$1 seconds');
const command =
  /^(?:(?:can|could|would|will) (?:you|u) )?(?:(?:please|pls|plz) )?(?:(\/?remind|ping|nudge)|(?:set|create|schedule|send) (?:me |us )?(?:a )?reminder)\b\s*/i;
const destination =
  /\b(?:privately|in (?:a |another |their |my |[\w.]+['’]s )?(?:dms?|private|another chat)|(?:via|on|by) (?:email|text|sms|whatsapp|telegram)|in another (?:group|chat)|(?:send|message|dm|text) (?:it |this )?(?:to )?@?\w+ (?:privately|directly))\b/i;
const inChat =
  /\b(?:(?:send (?:a |the )?(?:message|reminder)|message|ping)(?: me| us)? )?(?:here|in (?:this|the) (?:group ?chat|chat|group))$/i;
const trim = (s: string) =>
  s
    .trim()
    .replace(/^[,:; ]+|[,:;.!? ]+$/g, '')
    .trim();

// Parse clocks on a synthetic UTC calendar matching the sender's wall time.
// Durations instead advance the original instant, including over a DST change.
function dates(body: string, at: string, zone: string) {
  const local = Temporal.Instant.from(at).toZonedDateTimeISO(localZone(zone, at));
  const ref = new Date(local.toPlainDateTime().toString() + 'Z');
  return parse(body, { instant: ref, timezone: 0 }, { forwardDate: true });
}

function timing(body: string, at: string, zone: string) {
  const hits = dates(body, at, zone);
  if (hits.length !== 1 || hits[0].end) return;
  const { start, text, index } = hits[0];
  // A relative day means the current local clock time on that day. A bare
  // date like “Friday” still needs the sender to choose a time.
  const relativeDay =
    /^(?:in )?(?:\d+|[a-z]+) days?(?: from now)?$/i.test(text) && /^(?:in )| from now$/i.test(text);
  if (!start.isCertain('hour') && !relativeDay) return;
  const left = trim(body.slice(0, index)).replace(/(?:^| )(?:on|at|for)$/i, '');
  const right = trim(body.slice(index + text.length));
  const rest = trim(left + ' ' + right);
  if (/\b(?:today|tomorrow|tonight|yesterday|\d+\s*(?:am|pm|mins?|hours?|seconds?))\b/i.test(rest)) return;

  let dueAt: string | undefined;
  if (relativeDay) {
    const localTime = Temporal.Instant.from(at).toZonedDateTimeISO(localZone(zone, at)).toPlainTime();
    dueAt = appointmentInstant(start.date().toISOString().slice(0, 10), localTime.toString(), zone);
  } else if (
    start.isCertain('millisecond') &&
    /(?:seconds?|minutes?|hours?|secs?|mins?|hrs?|\d\s*[hms])\b/i.test(text)
  ) {
    // Chrono uses host-local calendar arithmetic for relative values, which
    // can turn a 60-minute timer into 120 minutes during spring forward.
    const origin = new Date('2000-01-15T12:00:00Z');
    const [duration] = parse(text, { instant: origin, timezone: 0 });
    if (!duration || !duration.start.isCertain('millisecond')) return;
    const elapsed = duration.start.date().getTime() - origin.getTime();
    dueAt = new Date(Date.parse(at) + elapsed).toISOString();
  } else {
    if (start.isCertain('timezoneOffset') || (start.isCertain('month') && !start.isCertain('day'))) return;
    if (
      !/(?:\d\s*[ap]\.?m\b|\b(?:1[3-9]|2[0-3]|0\d):\d\d\b|\b(?:noon|midnight|morning|evening|tonight|afternoon)\b)/i.test(
        text,
      )
    )
      return;
    const wall = Temporal.PlainDateTime.from(start.date().toISOString().slice(0, 19));
    if (start.isCertain('weekday') && start.get('weekday') !== wall.dayOfWeek % 7) return;
    dueAt = appointmentInstant(wall.toPlainDate().toString(), wall.toPlainTime().toString(), zone);
  }
  if (dueAt) return { dueAt, rest };
}

// A target is only a label in this conversation, never a destination or a
// lookup key. This route cannot contact a different chat or create an event.
export function parseChatReminder(
  text: string,
  at: string,
  timeZone: string,
  group: boolean,
): ChatReminderRequest | undefined {
  const input = text.trim().replace(/\s+/g, ' ');
  const lead = command.exec(input);
  if (!lead) return;
  let body = normalize(trim(input.slice(lead[0].length))).replace(/,? (?:please|pls|plz)$/i, '');
  if (!lead[1]) body = body.replace(/^for (me|us)\b/i, '$1');

  if (
    /\bbefore\b/i.test(body) ||
    /^(?:(?:me|us) )?(?:what|when|who|how|why|where|which|if|whether)\b/i.test(body)
  )
    return;
  if (input.length > 400 || privateDetails(input) || /(?:https?:\/\/|www\.)/i.test(input))
    return { kind: 'ask', text: 'can you leave out links and private details?' };
  if (destination.test(body))
    return { kind: 'ask', text: 'i can only post reminders in this chat. want to set one here?' };
  if (/\b(?:every|daily|weekly|monthly|recurring|repeat|each|yearly)\b/i.test(body))
    return { kind: 'ask', text: 'i can do one reminder at a time. which day and time?' };
  const here = inChat.test(body);
  body = trim(body.replace(inChat, ''));
  let target = /\bus (?:a )?reminder/i.test(lead[0]) ? 'us' : 'me';
  const collective = /^(me|us|everyone|all of us)\b/i.exec(body);
  if (collective) {
    target = /^me$/i.test(collective[1]) ? 'me' : 'us';
    body = trim(body.slice(collective[0].length));
  } else if (lead[1]) {
    // A single display name is accepted only before a time or task cue.
    const name =
      /^(@[a-z\d_.]{1,30}|[\p{L}][\p{L}'’-]{0,29})(?=,? (?:\d|(?:to|about|at|in|on|today|tonight|tomorrow|next|this|mon\w*|tue\w*|wed\w*|thu\w*|fri\w*|sat\w*|sun\w*)\b)|$)/iu.exec(
        body,
      )?.[1];
    if (
      name &&
      !isDateCue(name) &&
      !hasActivity(name) &&
      !/^(?:at|on|in|to|about|for|this|next|noon|midnight|appointment|meetup)$/i.test(name)
    ) {
      target = name[0].toUpperCase() + name.slice(1);
      body = trim(body.slice(name.length));
    }
  }
  if (!group && target !== 'me')
    return { kind: 'ask', text: 'i can remind you here. for someone else, ask in your group chat?' };
  // Keep shared meetups and dated "about dinner Friday" requests on the
  // RSVP path. A personal task can mention an activity anywhere in its text.
  if (!here && !/\bto\s+\w+/i.test(body)) {
    const datedEvent = /^about\b/i.test(body) && isDateCue(body);
    const activity = hasActivity(body) || /\b(?:meetup|appointment)\b/i.test(body);
    const hasVenue = /\bat\s+\p{L}/iu.test(body) && !/\bat (?:noon|midnight)\b/i.test(body);
    const taskAfterTime =
      /(?:\d\s*[ap]m|\bnoon|\bmidnight|\bseconds?|\bminutes?|\bhours?)[, ]+\p{L}/iu.test(body) &&
      !/^(?:about|for)\b/i.test(body);
    if (
      target === 'us'
        ? (activity || datedEvent) && !taskAfterTime
        : target === 'me' && activity && datedEvent && !hasVenue
    )
      return;
  }
  if (
    /\b(?:maybe|around|roughly|between|yesterday|last|ago|until|few|sometime|or|[ecmp][ds]?t|utc|gmt)\b|\d+\s*ish\b|\d\/\d/i.test(
      body,
    )
  )
    return when('what single date and time should i use in local time?');
  try {
    const parsed = timing(body, at, timeZone);
    if (!parsed) return when();
    if (Date.parse(parsed.dueAt) <= Date.parse(at))
      return when('that time has passed. what future time works?');
    const rest = parsed.rest.replace(inChat, '');
    const leadIn = /^(?:here |in this chat )?(to|about|for|of)\s+/i.exec(rest);
    const task = trim(rest.slice(leadIn?.[0].length ?? 0));
    if (task.includes('@') || /^(?:dm|text|send a message to|message)\s+\w+/i.test(parsed.rest))
      return { kind: 'ask', text: 'i can only send reminders in this chat. what should i say here?' };
    return {
      kind: 'schedule',
      target,
      task,
      dueAt: parsed.dueAt,
      ...(leadIn && { cue: leadIn[1].toLowerCase() === 'to' ? 'to' : 'about' }),
    };
  } catch {
    return when();
  }
}

// Only an isolated time can fill a question from the same chat. Replace
// the previous time in place to keep the caller's task and recipient intact.
export function completeReminderTime(
  originalText: string,
  answer: string,
  at: string,
  timeZone: string,
  group: boolean,
): ChatReminderRequest | undefined {
  const pending = parseChatReminder(originalText, at, timeZone, group);
  if (pending?.kind !== 'ask' || !pending.missingTime || answer.length > 60) return;
  const original = normalize(originalText.trim().replace(/\s+/g, ' '));
  let replacement = normalize(trim(answer));
  const result = timing(replacement, at, timeZone);
  if (!result || result.rest) return;
  const hits = dates(original, at, timeZone);
  if (hits.length > 1 || hits[0]?.end) return;
  if (!hits.length) return parseChatReminder(trim(original) + ' ' + replacement, at, timeZone, group);
  const { start, index, text } = hits[0];
  if (start.isCertain('day') || start.isCertain('weekday')) {
    const next = dates(replacement, at, timeZone)[0].start;
    if (!next.isCertain('day') && !next.isCertain('weekday')) {
      replacement = start.date().toISOString().slice(0, 10) + ' ' + replacement;
    }
  }
  return parseChatReminder(
    original.slice(0, index) + replacement + original.slice(index + text.length),
    at,
    timeZone,
    group,
  );
}
