import { z } from 'zod';
import { publicCitation } from './hugo-links';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../zone';
import { liveOpenTableSearch } from './opentable';
import { partyCount } from './form-fields';
import { parseSalonTurn } from './salon-language';
import { multipleBookings, suspicious } from './hugo-safety';
import { nonTableRequest } from './concierge-routing';

type Search = { search: () => Promise<string> };
const clean = (s: string) => s.trim().toLowerCase().replaceAll('’', "'").replace(/ +/g, ' ');
function names(text: string, labels: string[]) {
  const hits = labels.flatMap((label) => {
    const name = clean(label);
    const pos = (' ' + text + ' ').indexOf(' ' + name + ' ');
    if (pos < 0 || !name || name.length > 80 || /[<>@\p{Cc}\p{Cf}]/u.test(name)) return [];
    const after = text.slice(pos + name.length).trim();
    // An additional word may indicate a different branch. Fail closed.
    if (
      after &&
      !/^(?:for|at|on|next|this|today|tonight|tomorrow|tmr|tmrw|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|table|classes|availability|\d{4}-\d\d-\d\d)\b/.test(
        after,
      )
    )
      return [];
    return [{ label, rest: text.slice(0, pos) + ' ' + after }];
  });
  return hits.length === 1 ? hits[0] : undefined;
}

function restaurant(text: string, now: string): Search | undefined {
  if (nonTableRequest(text) || !/\b(?:open ?table|tables?|reservation|dinner|lunch|brunch)\b/.test(text))
    return;
  const ot = liveOpenTableSearch();
  if (!ot) return;
  const selected = names(text, ot.venues);
  // A unique short name is allowed. Never pick the first of multiple branches.
  const short =
    !selected &&
    names(
      text,
      ot.venues.map((v) => v.split(',')[0]),
    );
  const place = selected?.label || (short && ot.venues.find((v) => v.split(',')[0] === short.label));
  const rest = selected?.rest || (short && short.rest);
  if (!place || !rest) return;
  const count = partyCount(rest);
  if (!count || +count > 20) return;
  const dateWords = rest.replace(/\b(?:for|party of|group of)\s+(\d{1,2}|[a-z]+)\b/g, (match) =>
    partyCount(match) === count ? ' ' : match,
  );
  const zone = process.env.HUGO_OPENTABLE_TIME_ZONE || 'America/Vancouver';
  const slot = parseSalonTurn(dateWords, now, zone).window;
  if (
    !slot ||
    Date.parse(slot.until) - Date.parse(slot.from) !== 60000 ||
    Date.parse(slot.from) <= Date.parse(now)
  )
    return;
  const at = Temporal.Instant.from(slot.from)
    .toZonedDateTimeISO(localZone(zone, slot.from))
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });
  if (!/:(?:00|15|30|45)$/.test(at)) return;
  const params = new URLSearchParams({ term: place, covers: count, dateTime: at + ':00' });
  const link = 'https://www.opentable.ca/s?' + params;
  return {
    search: async () => {
      const found = await ot.available(place, +count, at).catch(() => false);
      const detail = place + ' for ' + count + ' on ' + labelTime(slot.from, zone);
      return (
        (found
          ? 'OpenTable shows a table at ' + detail + '. Finish here.'
          : 'I couldn’t verify a table at ' + detail + '. Check here.') +
        ' Nothing’s booked.\n' +
        link
      );
    },
  };
}

function labelTime(when: string, zone: string) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: localZone(zone, when),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return formatter.format(new Date(when)).replace(/[\s\u202f]*(AM|PM)$/i, (m) => m.trim().toLowerCase());
}

// Mindbody Affiliate production access is limited to approved locations.
// Use their returned location identity and time zone, not the user's clock.
const studioConfig = z
  .array(
    z.strictObject({
      name: z
        .string()
        .trim()
        .min(2)
        .max(70)
        .regex(/^[\p{L}\p{N} .’&'-]+$/u),
      locationId: z.int().positive(),
      timeZone: z.string().min(1).max(64),
      url: z.string().refine((url) => !!publicCitation(url)),
    }),
  )
  .max(100);
const availableClass = z.object({
  id: z.int().positive(),
  name: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[\p{L}\p{N} '\u2019&+,:()-]+$/u),
  availableCapacity: z.int().positive(),
  startDateTime: z.iso.datetime(),
  endDateTime: z.iso.datetime(),
  availability: z.object({ statusCode: z.literal(10) }),
  location: z.object({ id: z.int(), olsonTimeZone: z.string() }),
});
function studio(text: string, now: string): Search | undefined {
  if (!/\b(?:mindbody|class(?:es)?|yoga|pilates|spin|barre|fitness|workout|boxing)\b/.test(text)) return;
  const {
    HUGO_MINDBODY_AFFILIATE_API_KEY: key,
    HUGO_MINDBODY_CLIENT_KEY: client,
    HUGO_MINDBODY_CLIENT_SECRET: secret,
    HUGO_MINDBODY_LOCATIONS: config,
  } = process.env;
  if (!key || !client || !secret || !config) return;
  const locations = studioConfig.parse(JSON.parse(config));
  const selected = names(
    text,
    locations.map((s) => s.name),
  );
  if (!selected) return;
  const { locationId, timeZone, url, name } = locations.find((s) => s.name === selected.label)!;
  const { window } = parseSalonTurn(selected.rest, now, timeZone);
  if (!window || Date.parse(window.until) - Date.parse(now) > 365 * 86400000) return;
  const service = /\b(?:yoga|pilates|spin|barre|boxing)\b/.exec(selected.rest)?.[0];
  const from = Date.parse(window.from),
    until = Date.parse(window.until);
  const params = new URLSearchParams({
    startDateTime: window.from,
    endDateTime: window.until,
    availableForBooking: 'true',
    maxResults: '50',
    orderBy: 'startDateTime',
  });
  const endpoint =
    'https://mb-api.mindbodyonline.com/affiliate/api/v1/locations/' + locationId + '/classes?' + params;
  return {
    search: async () => {
      const fallback = 'I couldn’t verify an opening at ' + name + '. Check their schedule here.\n' + url;
      try {
        const result = await fetch(endpoint, {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
          headers: {
            'User-Agent': 'Hugo',
            'API-Key': key,
            Authorization: 'Basic ' + Buffer.from(client + ':' + secret).toString('base64'),
          },
        });
        if (!result.ok) return fallback;
        const { items } = z.object({ items: z.array(z.unknown()).max(50) }).parse(await result.json());
        for (const row of items) {
          const found = availableClass.safeParse(row).data;
          if (!found || found.location.id !== locationId || found.location.olsonTimeZone !== timeZone)
            continue;
          const start = Date.parse(found.startDateTime);
          if (
            start < from ||
            start >= until ||
            start <= Date.parse(now) ||
            Date.parse(found.endDateTime) <= start
          )
            continue;
          if (
            service &&
            !clean(found.name)
              .split(/[^a-z]+/)
              .includes(service)
          )
            continue;
          return (
            'Mindbody shows ' +
            found.name +
            ' at ' +
            name +
            ' on ' +
            labelTime(found.startDateTime, timeZone) +
            '. Finish here. Nothing’s booked.\n' +
            url
          );
        }
        return fallback;
      } catch {
        return fallback;
      }
    },
  };
}

// Return only a read-only job. The DM worker runs network I/O after releasing
// the transaction. Neither operator credentials nor diner fields enter the text.
export function partnerRequest(text: string, now: string): Search | undefined {
  if (text.length > 280 || !Number.isFinite(Date.parse(now)) || suspicious(text) || multipleBookings(text))
    return;
  const q = clean(text)
    .replace(/^(?:(?:hey|hi|yo)[, ]+)?@?hugo(?:thedog\.co)?[,! ]+/, '')
    .replace(/[.?!]+$/, '');
  if (
    !/^(?:(?:please|pls|can you|could you|can u|could u|i want to) )?(?:check|find|get|look up|book|reserve|search|show|any|is there|are there|what|when)\b/.test(
      q,
    ) ||
    /[@$<>]|https?:|www\.|\b(?:except|not|no|maybe|if|or|instead|don't|never|cancel|change|remind\w*|already|pay|card|deposit|allerg\w*|outdoor\w*|wheelchair|waitlist|unsubscribe)\b/.test(
      q,
    )
  )
    return;
  try {
    return restaurant(q, now) ?? studio(q, now);
  } catch {
    return;
  }
}
