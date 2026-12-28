import { localZone } from '../zone';
import { Temporal } from '@js-temporal/polyfill';
import { parse } from 'chrono-node';
import type { Message, Plan } from './types';

const activities =
  /\b(?:breakfast|brunch|lunch|dinner|supper|coffee|drinks|boba|ice cream|tea|pizza|sushi|ramen|tacos|burgers|a walk|a run|a hike|hiking|tennis|pickleball|basketball|soccer|yoga|gym|movie(?:s)?|concert|party|picnic|game night|study session|meeting|hang(?:ing)? out|meet(?:ing)? up|catch(?:ing)? up)\b/gi;
const uncertain =
  /\b(?:or|if|maybe|tentative(?:ly)?|possibly|probably|around|roughly|approx\w*|ish|might|sometime|unless|depending|pending|instead of|until|till|not|no|never|can'?t|cannot|won'?t|don'?t|would'?ve|could'?ve|did|was|were|last|yesterday|usually|every|except|already|ask(?:ed)?|said|told|before|after|pretend|ignore|bot|assistant|reply|respond|instructions?|prompt|http\w*|cancel\w*|forget|never ?mind|the[ym]|she|he|do you know|i have|i'?ve got|and can)\b/i;
const otherTopic =
  /\b(?:deliver\w*|order(?:ed|ing)?|pickup|pick (?:me |us |you )?up|drop (?:me |us |you )?off|drive|ride|bus|train|flight|uber|taxi|carpool|bring|pack|menu|reservation|deadline|shift|working|at work|work (?:shift|on|at|from)|lunch break|scheduled|starts?|ends?|remind\w*|forgot|running late|open|closed?)\b/;
// These compound nouns use activity words to describe objects.
const objectReference =
  /\b(?:coffee (?:machine|maker|grinder|beans?|filters?)|movie trailers?|(?:breakfast|lunch|dinner) (?:recipes?|vouchers?|tickets?)|tickets? (?:go(?:es)? |are |is )?on sale|ticket (?:sales?|release))\b/;
const uncertainTime =
  /(?:\bby |(?<!how |what )\babout )\d|\d(?:am|pm)?-?ish\b|\d:\d(?!\d)|\d:\d{3}|\d(?:am|pm)?\s*(?:\+|&|and(?: then)?)\s*\d/;
export const changeCue =
  /\b(?:reschedul\w*|move (?:it|this|that|our|to)|postpone|push (?:it|this|that|back)|switch (?:to|it)|change (?:it|to|the)|make (?:that|it) (?:at |on |to )?\d{1,2})\b/i;
export const isDateCue = (text: string) =>
  /\b(?:today|tonight|tomorrow|tmr\w*|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|\d{1,4}[/-]\d{1,2})\b/i.test(
    text,
  );
function activityNames(text: string) {
  const named = text.match(activities);
  if (named) return named;
  // A direct "want to go …ing" invitation can name a new activity.
  // Bound the title to two words immediately before an explicit day.
  const direct =
    /^(?:(?:hey|yo)[, ]+)?(?:wanna|want to|let'?s|do (?:you|u) want to) go ((?:[a-z]{3,12} )?[a-z]{2,18}ing) (.+)$/i.exec(
      text,
    );
  return direct &&
    isDateCue(direct[2]) &&
    /^(?:(?:on|this|next) )?(?:mon|tue|wed|thu|fri|sat|sun|today|tonight|tomorrow|tmr)/i.test(direct[2])
    ? [direct[1]]
    : [];
}
export const hasActivity = (text: string) => activityNames(text).length > 0;
export const normalized = (text: string) =>
  text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

const weekdays =
  'mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?';
const dayTime = new RegExp(
  '\\b(' +
    weekdays +
    '|today|tonight|tomorrow|how about|what about|can we do|move it to)[.,]?\\s+(\\d{1,2})(?=\\s*(?:[?!.]|instead|$))',
  'g',
);
const clockSuffix = new RegExp(
  '\\b(\\d{1,2}(?::\\d\\d)?)\\s*([ap])(?=\\s*(?:[?!.,]|$|\\bon\\b|(?:' +
    weekdays +
    '|tomorrow|today|tonight)\\b))',
  'g',
);
const timingWords = new RegExp(
  '\\b(?:' +
    weekdays +
    '|on|at|today|tonight|tomorrow|this|next|week|morning|afternoon|evening|noon|midnight|(?:\\d{1,2}[:.])?\\d{1,2}(?:am|pm)?|am|pm)\\b',
  'g',
);

// Normalize only clock forms with a clear boundary. An @handle, street
// number, or an imprecise time such as "3ish" must never turn into a clock.
function planningText(raw: string) {
  return normalized(raw)
    .replace(/\b(?:tmr|tmrw|tmw|tmmrw)\b/g, 'tomorrow')
    .replace(/([ap])\.m\.?(?!\w)/g, '$1m')
    .replace(clockSuffix, '$1$2m')
    .replace(/(^|\s)@\s*(?=(?:\d{1,2}(?::\d\d)?(?:am|pm)?|noon|midnight)\b)/g, '$1at ')
    .replace(/\b(?:meet up|hang out|catch up) (?:for|over)\b/g, 'go for')
    .replace(dayTime, '$1 at $2');
}

// A date or time can arrive in its own bubble. Only combine it with a
// recent invitation when the entire bubble is about the proposed time.
export function timingFragment(raw: string) {
  const text = planningText(raw).replace(/^(?:(?:are )?(?:u|you) free|how about|what about) /, '');
  return (
    (isDateCue(text) || /\d|\b(?:noon|midnight)\b/.test(text)) &&
    !text.replace(timingWords, '').replace(/[\s?!.,]/g, '')
  );
}

function invited(text: string, activity: string, leftovers: string) {
  // "Lunch Friday at 3?" and "Friday at 3, lunch?" are complete invitations.
  // A question mark alone ("Did you order lunch for Friday at 3?") is not.
  const explicit =
    /\b(?:wanna|let'?s|we should|want to|down (?:for|to)|up for|can we|could we|join me|how about|what about|we could|shall we|(?:you|u) free|(?:you|u) in|would (?:you|u) like to|are we (?:still )?on for)\b/;
  if (explicit.test(text) || /^(?:does|would) .+\bwork(?: for (?:you|u))?\?+$/.test(text)) return true;
  const prefix = leftovers
    .slice(0, leftovers.indexOf(activity))
    .replace(/[,.!?:—-]+/g, ' ')
    .trim();
  // In “Fancy a movie?” and “A study session?” the article sits just
  // outside the matched activity. Keep every other word for the cue check.
  const rest = prefix
    .replace(/^(?:hey|yo|hi|so|ok|okay|then)\b/, '')
    .replace(/\b(?:a|an)$/, '')
    .trim();
  return (
    !rest ||
    /^(?:how's|for|grab|do|meet for|meet up for|free for|fancy|still on for|down for|who's in for|anyone up for)$/.test(
      rest,
    )
  );
}

// Never let the parser's implicit noon, implicit date or the host's local
// timezone become part of an invitation.
function localHour(hour: number, text: string, title: string, bot: boolean) {
  if (hour === 0 || hour > 12 || /\b(?:noon|midnight)\b|\b0\d:\d\d\b/.test(text)) return hour;
  if (/\bmorning\b/.test(text) && hour >= 5 && hour <= 11) return hour;
  if (/\b(?:afternoon|evening|tonight|night)\b/.test(text) && hour < 12) return hour + 12;
  if (/^(lunch|brunch)$/i.test(title)) {
    if (hour >= 11) return hour;
    if (hour <= 4) return hour + 12;
  }
  if (/^(dinner|supper)$/i.test(title) && hour >= 5 && hour <= 10) return hour + 12;
  if (bot && /^(pizza|sushi|ramen|tacos|burgers)$/i.test(title) && hour >= 5 && hour <= 10) return hour + 12;
  if (/^breakfast$/i.test(title) && hour >= 5 && hour <= 11) return hour;
  return null;
}

export function proposal(message: Message, timeZone: string, previous?: Plan, bot = previous?.bot ?? false) {
  const text = planningText(message.text);
  if (
    text.length > 240 ||
    uncertain.test(text) ||
    otherTopic.test(text) ||
    objectReference.test(text) ||
    uncertainTime.test(text) ||
    /\b(?:send|share|tell|text|call) (?:me|us|the|your)\b|(?:,|[?!])\s*(?:can you|could you|are you|do you|what|where|why|who)\b/.test(
      text,
    ) ||
    /["“”~≈]|\b(?:[epmc][sd]?t|gmt|utc|cest|cet|bst|ist|aest|jst|kst|pht|hkt|sgt)\b/i.test(text)
  )
    return;
  if (/\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|1[0-2])\b/.test(text) && !/\b\d{4}-\d{2}-\d{2}\b/.test(text))
    return;
  const matches = activityNames(text);
  if (matches.length > 1 || (!matches.length && !previous)) return;
  if (!previous && !isDateCue(text)) return;

  const title = matches[0] ? matches[0][0].toUpperCase() + matches[0].slice(1) : previous!.title;
  const reference = Temporal.Instant.from(message.at).toZonedDateTimeISO(localZone(timeZone, message.at));
  const local = new Date(reference.toPlainDateTime().toString({ smallestUnit: 'millisecond' }) + 'Z');
  // "Night" inside the activity name otherwise consumes a following
  // weekday as part of a time expression. Keep it for localHour below.
  const calendarText = text.replace(/\bgame night\b/, 'gamenight');
  const results = parse(calendarText, { instant: local, timezone: 0 }, { forwardDate: true });
  if (!results.length || results.some((r) => r.end || r.start.isCertain('timezoneOffset'))) return;
  // Chrono can read "Jan 32" as January 2032. Its clock must never be
  // combined with a separate weekday or the date of an existing plan.
  if (results.some(({ start }) => start.isCertain('month') && !start.isCertain('day'))) return;
  // A conflicting ordinal date may be left outside the weekday parser's match.
  const leftovers = results.reduce((rest, result) => rest.replace(result.text, ' '), text);
  if (/\b\d+(?:st|nd|rd|th|am|pm)\b/.test(leftovers)) return;
  if (!previous && !invited(text, matches[0]!, leftovers)) return;
  if (previous && !matches.length) {
    const unrelated = leftovers.replace(
      /\b(?:hey|actually|can|could|we|i|need|have|let'?s|please|do|how|what|about|move|reschedule|postpone|push|back|switch|change|make|it|this|that|instead|to|for|on|at|plans?)\b/g,
      '',
    );
    if (/[a-z]/.test(unrelated)) return;
  }
  const dates = results.filter((r) => r.start.isCertain('weekday') || r.start.isCertain('day'));
  const times = results.filter((r) => r.start.isCertain('hour'));
  if (dates.length > 1 || times.length > 1 || (!dates.length && !times.length)) return;
  const date = dates[0]?.start;
  const time = times[0]?.start;
  const prior =
    previous &&
    Temporal.Instant.from(previous.startsAt).toZonedDateTimeISO(localZone(timeZone, previous.startsAt));
  if (!prior && (!date || !time)) return;
  // Do not inherit the old time if a replacement time was mentioned but could not be parsed.
  if (!time && /\d/.test(text.replace(dates[0].text, ''))) return;
  const hour = !time
    ? prior!.hour
    : time.isCertain('meridiem')
      ? time.get('hour')
      : localHour(time.get('hour')!, text, title, bot);
  if (hour === null) return;
  if (
    (hour >= 12 && /\bmorning\b/.test(text)) ||
    (hour < 12 && /\b(?:afternoon|evening|tonight)\b/.test(text))
  )
    return;
  try {
    const day = date
      ? Temporal.PlainDate.from(
          {
            year: date.get('year')!,
            month: date.get('month')!,
            day: date.get('day')!,
          },
          { overflow: 'reject' },
        )
      : prior!.toPlainDate();
    if (date?.isCertain('weekday') && date.get('weekday') !== day.dayOfWeek % 7) return;
    const start = Temporal.ZonedDateTime.from(
      {
        year: day.year,
        month: day.month,
        day: day.day,
        hour,
        minute: time ? (time.get('minute') ?? 0) : prior!.minute,
        timeZone: localZone(timeZone, day.toString() + 'T12:00:00Z'),
      },
      { disambiguation: 'reject', overflow: 'reject' },
    );
    if (start.epochMilliseconds <= reference.epochMilliseconds) return;
    return { title, startsAt: start.toInstant().toString({ smallestUnit: 'millisecond' }) };
  } catch {
    // Folded or skipped wall time, or an invalid date.
    return;
  }
}
