import { parse } from 'chrono-node';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../zone';
import { privateDetails } from './action-intent';
import type { CatalogRequest } from './catalog-tools';
import type { ToolRequest } from './tool-connectors';

export type Work = { tool: ToolRequest | CatalogRequest; binding: string; summary: string };
type Preview = { tool: ToolRequest; summary: string; handoff: string };
const noPrivate = 'leave out addresses, links and private details';
const local = 'America/Vancouver';

function calendar(body: string, now: string): Preview | string {
  const missing = 'what’s the event, day and time? try “add dinner Friday at 7pm to my calendar”';
  body = body.replace(/\b(?:in )?Vancouver time\b/gi, '').trim();
  // Chrono's forwardDate option can turn "last Friday" into next Friday.
  if (/\b(?:last|previous) (?:week|month|year|mon|tue|wed|thu|fri|sat|sun)\w*\b/i.test(body))
    return 'that time has passed. what future day and time should i use?';
  // The locale of the person writing 3/4 is unknown. ISO dates are unambiguous.
  if (/(?:^|[^\d-])\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/.test(body))
    return 'which date is that? spell out the month or use YYYY-MM-DD';
  const duration = /\bfor (\d{1,4})\s*(minutes?|mins?|hours?|hrs?)\b/i.exec(body);
  const minutes = duration ? Number(duration[1]) * (/^h/i.test(duration[2]) ? 60 : 1) : 60;
  if (
    !minutes ||
    minutes > 1440 ||
    /\b[a-z]+ time\b|[a-z_]+\/[a-z_]+|\b(?:am|pm)\s*[+-]\d/i.test(body) ||
    /\b(?:every|repeat|recurring|weekly|monthly|daily|annually|biweekly|or|instead|possibly|maybe|until|invite|guests?|attendees?|all day|tomorrow or|[epmc][sd]?t|gmt|utc)\b/i.test(
      body,
    )
  )
    return 'send one event with a single date and time in Vancouver time';
  const raw = body
    .replace(duration?.[0] ?? '', '')
    .replace(/^(?:an? )?(?:calendar )?(?:event|appointment)\s+(?:for )?/i, '')
    .trim();
  const t = Temporal.Instant.from(now).toZonedDateTimeISO(localZone(local, now));
  const ref = new Date(t.toPlainDateTime().toString() + 'Z');
  const hits = parse(raw, { instant: ref, timezone: 0 }, { forwardDate: true });
  if (hits.length !== 1 || hits[0].end) return missing;
  const { start, text } = hits[0];
  const title = raw
    .replace(text, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(?:on|at|for)\s*$/i, '')
    .replace(/^(?:for |on |at )|^[,.: ]+|[,.:!? ]+$/gi, '')
    .trim();
  if (
    !title ||
    title.length > 130 ||
    /^(it|this|that|that one|the plan|this plan|event)$/i.test(title) ||
    (!start.isCertain('weekday') && !start.isCertain('day')) ||
    !start.isCertain('hour') ||
    !/(?:\d\s*(?:[ap]\.?m\.?\b)|\b(?:1[3-9]|2[0-3]|0\d):\d\d\b|\bnoon\b|\bmidnight\b)/i.test(text) ||
    start.isCertain('timezoneOffset') ||
    /\b\d{1,2}\/\d{1,2}\b|\b\d+\s*(?:am|pm|minutes?|hours?)\b/i.test(title)
  )
    return missing;
  let wall = Temporal.PlainDateTime.from(start.date().toISOString().slice(0, 16));
  if (start.isCertain('weekday')) {
    if (start.get('weekday') !== wall.dayOfWeek % 7) return missing;
    // Keep a later time today on today's weekday. An explicit next week
    // remains next week, including near the UTC day boundary.
    if (!start.isCertain('day') && t.dayOfWeek === wall.dayOfWeek && !/\bnext\b/i.test(text))
      wall = t.toPlainDate().toPlainDateTime(wall.toPlainTime());
  }
  const date = wall.toZonedDateTime(localZone(local, wall.toString() + 'Z'), { disambiguation: 'reject' });
  if (date.epochMilliseconds <= Date.parse(now))
    return 'that time has passed. what future day and time should i use?';
  const startsAt = date.toInstant().toString();
  const end = date.add({ minutes }).toInstant().toString();
  const compact = (s: string) => s.replace(/[-:]/g, '');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: compact(startsAt) + '/' + compact(end),
    stz: local,
    etz: local,
  });
  const summary =
    title +
    ' · ' +
    wall.toString({ smallestUnit: 'minute' }).replace('T', ' ') +
    ' Vancouver · ' +
    minutes +
    ' min';
  return {
    tool: { kind: 'calendar', title, startsAt, durationMinutes: minutes, timeZone: local },
    summary,
    handoff:
      summary +
      '\nopen this in Google Calendar and tap save\nhttps://calendar.google.com/calendar/r/eventedit?' +
      params,
  };
}

// Only an explicit user command may propose a private connected-account write.
// Drafts never include contact details from the conversation. The account
// owner enters the recipient at review time.
export function workRequest(text: string, now: string): Preview | string | undefined {
  const s = text
    .trim()
    .replace(/^(?:(?:can|could|would|will) (?:you|u) |please |pls |hey ){1,3}/i, '')
    .replace(/\s+(?:please|pls)\??$/i, '');
  if (
    /^(?:can i |do you |can you )?(?:read|access|check|show|search|list|summari[sz]e|open|look (?:at|through))\b.*\b(?:email|emails|gmail|mailbox|inbox|calendar|schedule)\b/i.test(
      s,
    )
  )
    return 'i can help draft an email or prepare an event. i can’t read private inboxes or calendars here';
  if (/^(?:send|forward|reply to)\b.*\b(?:mail|email|gmail|e-mail)\b/i.test(s))
    return 'i can draft it for you to review in Gmail. what should it say?';
  const cal =
    /^(?:add|put|save|schedule|create|make)\s+(.+?)\s+(?:on|in|to|into)\s+(?:(?:my|the|our|a)\s+)?(?:google\s+)?calendar[.!?]*$/i.exec(
      s,
    )?.[1] ??
    /^(?:\/calendar|(?:add|create|make|schedule|save) (?:an? )?(?:(?:google )?calendar )?(?:event|appointment)|(?:add|save) to (?:my |the )?(?:google )?calendar)(?=[\s:]|$)(?:\s+for\b)?[ :]*([\s\S]*)$/i.exec(
      s,
    )?.[1];
  const email =
    /^(?:\/email(?=[\s:]|$)|(?:create |make )?(?:draft|write|compose)(?: (?:me |us )?(?:an? )?(?:e-?mail|gmail)(?: draft)?)\b)\s*[,.:]?\s*([\s\S]*)$/i.exec(
      s,
    )?.[1];
  const task =
    /^(?:\/gtask(?=[\s:]|$)|(?:add|create|make) (?:a )?google task\b|add (?:to )?(?:my )?google tasks\b)\s*(?:to\s+|[:,-]\s*)?([\s\S]*)$/i.exec(
      s,
    )?.[1] ?? /^add (.+) to (?:my )?google tasks[.!?]*$/i.exec(s)?.[1];
  if (cal === undefined && email === undefined && task === undefined) return;
  if (
    privateDetails(s) ||
    /[@<>\p{Cc}\p{Cf}]|https?:|www\.|\b(?:secret|passcode|api key|access token|pin code|login code)\b/iu.test(
      s,
    ) ||
    s.length > 460
  )
    return noPrivate;
  if (
    /\b(?:never ?mind|cancel (?:this|that)|(?:don['’]?t|do not|never)\s+(?:add|create|save|draft|write|schedule|put|send|do it)\b|(?:don['’]?t|do not)[.!?]*$)/i.test(
      s,
    )
  )
    return 'i’ll leave that alone';
  if (
    /\b(?:and|then|also) (?:then )?(?:send|forward|schedule|book|buy|draft|create|add) (?:an? |the |my )?(?:mail|email|event|appointment|task|flight|table|it)\b/i.test(
      s,
    )
  )
    return 'send one request at a time so you can review each one';
  if (cal !== undefined) {
    try {
      return calendar(cal, now);
    } catch {
      return 'what day and time in Vancouver should i use?';
    }
  }
  if (task !== undefined) {
    const title = task.trim();
    if (
      !/[\p{L}\d]/u.test(title) ||
      /^(?:to|this|it|that|that one|a task|task)[.!?]*$/i.test(title) ||
      title.length > 150
    )
      return 'what should the Google task say?';
    return {
      tool: { kind: 'task', title },
      summary: title,
      handoff: 'Google Tasks isn’t linked here. say “add a task to ' + title + '” to keep it in this chat',
    };
  }
  const parts = /^(?:subject[ :]+)?([^|]{1,90})\s*\|\s*([^|]+)$/i.exec(email!);
  const subject = parts?.[1].trim() || 'Quick note';
  const body = (parts?.[2] ?? email!).replace(/^(?:saying|that says|with the text)\s+/i, '').trim();
  if (
    !/[\p{L}\d]/u.test(body) ||
    (email!.includes('|') && (!parts || !parts[1].trim())) ||
    /^(?:to|for|about)\b|^(?:saying|that says|with the text|it|this|that)[.!?]*$/i.test(body) ||
    /^(?:to|bcc|cc|recipient)\b/i.test(subject)
  )
    return 'what should it say? try “draft an email saying i’ll be there at 7”. add the recipient privately';
  const link =
    'https://mail.google.com/mail/?' + new URLSearchParams({ view: 'cm', fs: '1', su: subject, body });
  return {
    tool: { kind: 'email', to: '', subject, body },
    summary: subject + '\n' + body,
    handoff: 'open this in Gmail, add the recipient and review it before sending\n' + link,
  };
}

export const workLabels = {
  email: 'Gmail draft',
  calendar: 'Google Calendar event',
  task: 'Google task',
} as const;
