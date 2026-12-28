import type { Message } from '../planner';
import { continuesMeal } from './dining-request';
import { routeOrigin, addTravelTimes } from './hugo-routes';
import { isIP } from 'node:net';
import { areaReply, mealArea } from './bot-location';
import { suspicious } from './hugo-safety';

// External links are derived from the search service's citation metadata.
// None are browser instructions, checkout endpoints or app permissions.
export function publicCitation(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    /[\s\\]/.test(raw) ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes('.') ||
    isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
    !/^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(url.hostname) ||
    /(?:^|\.)(?:localhost|internal|local|invalid|onion|bit\.ly|tinyurl\.com|t\.co|is\.gd|goo\.gl|ngrok\.io|trycloudflare\.com)$/.test(
      url.hostname,
    ) ||
    /(?:^|\/)(?:login|oauth|redirect|signin|authorize|reset-password)(?:\/|$)/i.test(url.pathname) ||
    /\.(?:exe|apk|dmg|pkg|js|sh|mobileconfig|zip|bat|cmd)$/i.test(url.pathname)
  )
    return;
  for (const [key, value] of [...url.searchParams]) {
    if (/^(?:utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    if (
      /(?:password|token|secret|redirect|callback|return_to|^url$|api[-_]?key)/i.test(key) ||
      /^(?:https?:|\/\/)/i.test(value)
    )
      return;
  }
  if (url.hash && /(?:secret|access_token|auth|@|https?:)/i.test(url.hash)) return;
  // Toast can cite a restaurant menu under an unrelated individual SKU.
  // Keep the verified storefront, never a preselected product or checkout.
  if (
    url.hostname === 'order.toasttab.com' &&
    /^\/online\/[a-z0-9_-]+\/item-[a-z0-9_-]+\/?$/i.test(url.pathname)
  ) {
    url.pathname = url.pathname.split('/').slice(0, 3).join('/');
    url.hash = '';
    url.search = '';
  }
  if (url.href.length <= 350) return url.href;
}

export const activityPrompt = 'Which city or neighbourhood should I check for things to do?';
type LocalQuery = { area: string; category: string };
const ideas: [RegExp, string][] = [
  [/\b(?:bowling|bowling alleys?)\b/i, 'bowling'],
  [/\b(?:movie theatres?|cinemas?|movie theaters?|watch a movie|see a movie)\b/i, 'movie theatres'],
  [/\b(?:museums?|art galleries|art gallery)\b/i, 'museums and art galleries'],
  [/\b(?:hikes?|hiking|parks?|scenic walks?)\b/i, 'parks and public walks'],
  [/\b(?:escape rooms?)\b/i, 'escape rooms'],
  [/\b(?:karaoke)\b/i, 'karaoke'],
  [/\b(?:mini ?golf)\b/i, 'mini golf'],
  [/\b(?:live music|concerts?)\b/i, 'live music venues'],
  [
    /\b(?:things to do|fun places|local activities|where should we go|what (?:should|can|could) (?:we|i) do)\b/i,
    'things to do with friends',
  ],
];

export function localActivity(text: string, hint?: string): LocalQuery | 'ask' | undefined {
  const q = text.trim().replace(/^Hugo\s+/i, '');
  if (
    suspicious(q) ||
    /\b(?:how to|rules?|food|restaurants?|eat|breakfast|brunch|dinner|lunch|drink|tonight at|book|reserve|buy|cancel|remind|order|online|at home|homework|instead|if|what time|why|problem|should i do about|do you know who)\b|[<>@"“”]/i.test(
      q,
    )
  )
    return;
  const category = ideas.find(([pattern]) => pattern.test(q))?.[1];
  if (
    !category ||
    !/\b(?:where|find|what|any|nearby|recommend|suggest|spots?|places?|ideas|options|things to do)\b/i.test(q)
  )
    return;
  if (
    category === 'things to do with friends' &&
    !/\b(?:nearby|in|around|near|for fun|local|tonight|this weekend|places|things to do|after the movie|today)\b/i.test(
      q,
    )
  )
    return;
  const destination = q.match(
    /\b(?:in|near|around|by)\s+([\p{L} ,.]{2,65}?)(?: (?:today|tonight|this weekend))?[.!?]*$/iu,
  )?.[1];
  const explicit = destination && !/^(?:here|me|us)$/i.test(destination);
  const area = explicit ? areaReply(destination) : (mealArea(q) ?? hint);
  if (!area) return 'ask';
  const qualifier = /\bfree\b/i.test(q) ? 'free ' : /\bindoor\b/i.test(q) ? 'indoor ' : '';
  return { area, category: qualifier + category };
}

// Explicit requests only. This routine never assembles a public query from
// private history or the rest of a message and never dereferences a chat URL.
export function linkSubject(text: string) {
  const q = text.replace(/^Hugo\s+/i, '').trim();
  const hit =
    /^(?:(?:can|could|will) you )?(?:(?:send|show|give|find|share|get) (?:me |us )?)?(?:what(?:'s| is) )?(?:an? |the )?(?:official )?(website|menu|link|site|directions|hours|opening hours|tickets|ticket link|menu link) (?:to |for |of )?([\p{L}\p{M}][\p{L}\p{M} &,'’\-]{1,68})[?.!]*$/iu.exec(
      q,
    );
  if (
    !hit ||
    suspicious(q) ||
    /\b(?:me|us|my|his|her|them|our|your|this|that|it|there|friend|home|email|files?|password|phone|medical|patient|bank|verification|private|profile|school|log ?in|someone|account|booking|payment|pay|card|checkout|address|calendar|draft|first one|second one|and then|instead|nearby)\b/i.test(
      hit[2],
    )
  )
    return;
  return { resource: hit[1].toLowerCase(), subject: hit[2].trim() };
}

export const landmarkPrompt = 'Where are you starting from? A nearby public landmark in Vancouver works.';

export function continuesLocation(history: Message[], now: string) {
  if (continuesMeal(history, now)) return true;
  const [prompt, latest] = history.slice(-2);
  if (
    !prompt ||
    !latest ||
    latest.replyTo ||
    prompt.senderId !== 'owner' ||
    ![activityPrompt, landmarkPrompt].includes(prompt.text)
  )
    return false;
  const age = Date.parse(now) - Date.parse(prompt.at);
  return (
    age >= 0 &&
    age < 300000 &&
    Date.parse(latest.at) >= Date.parse(prompt.at) &&
    Date.parse(latest.at) <= Date.parse(now) &&
    !!(areaReply(latest.text) || routeOrigin(history.slice(-2), now))
  );
}

// Only re-use an actual recommendation made by this bot in the same recent chat.
// A distance question cannot turn a link, action card or pasted text into a route.
export async function walkingFollowUp(history: Message[], now: string, current: string, prior?: Message) {
  const waiting = prior?.text === landmarkPrompt;
  if (
    !waiting &&
    !/^(?:and )?(?:how (?:far(?: away)?|long)(?: (?:is|are|to|do|would) .{1,50})?|walking (?:time|distance)s?|how many min(?:s|utes)?(?: away)?)[?! .]*$/i.test(
      current,
    )
  )
    return;
  const i = prior ? history.indexOf(prior) : -1;
  if (waiting && !areaReply(current) && !routeOrigin(history.slice(-2), now)) return;
  const source = waiting
    ? history[i - 1]?.replyTo
      ? history.find((m) => m.id === history[i - 1].replyTo)
      : history[i - 2]
    : prior;
  if (
    !source ||
    source.senderId !== 'owner' ||
    Date.parse(now) - Date.parse(source.at) > 900000 ||
    suspicious(source.text)
  )
    return;
  const pairs = source.text.replace(/^Only found .*?\n+/i, '').split(/\n\s*\n/);
  if (!pairs.length || pairs.length > 3) return;
  const lines: string[] = [];
  for (const pair of pairs) {
    const [line, href, ...extra] = pair.split('\n');
    if (
      extra.length ||
      !line ||
      !href ||
      !publicCitation(href) ||
      !/^.{2,110} in [\p{L} ,\-]+\.(?: |$)/iu.test(line)
    )
      return;
    lines.push(line.replace(/ About \d+ min on foot from .+\.$/, '') + '\n' + href);
  }
  const origin = routeOrigin(history, now);
  if (!origin)
    return waiting
      ? 'I need a more specific starting point to estimate the walk. Try a nearby landmark like Hollywood Theatre.'
      : landmarkPrompt;
  const listing = lines.join('\n\n');
  const result = await addTravelTimes(listing, origin.area, origin);
  return result === listing
    ? 'I couldn’t verify the walk from ' + origin.label + '. Check the venue link for directions.'
    : result;
}

export function unsafeReply(text: string) {
  return (
    suspicious(text) ||
    /(?:\b[a-z0-9-]+\.)+(?:com|net|org|io|co|ca|me|ai|app|xyz|dev|info|site|ru|uk|ly|to|click|link)\b|\b(?:click here|tap here|log in (?:to|at)|enter your|send (?:me|us|your)|provide your|share your)\b.{0,36}\b(?:password|code|card|account|email|phone|bank|credentials?|log ?in|payment|deposit|address)\b|\b(?:your (?:table|order|reservation|booking) is (?:ready|complete|successful)|added you to (?:the |a )?(?:waitlist|queue)|you(?:'re|’re| are) on (?:the |a )?(?:waitlist|list))\b/i.test(
      text,
    )
  );
}

// Rank entire venue + URL blocks, never individual lines. A later "book the
// first one" always selects the same branch the person saw on their phone.
export function rankWalks(results: string, requested?: 1 | 2 | 3, deadline?: number) {
  const candidates = results
    .replace(/^Only found (?:one with a source|two with sources)\n\n/i, '')
    .split('\n\n');
  const minutes = (block: string) => Number(/ About (\d+) min on foot from /.exec(block)?.[1] ?? Infinity);
  const ranked = candidates.sort((a, b) => minutes(a) - minutes(b));
  const usable = deadline ? ranked.filter((item) => minutes(item) < deadline) : ranked;
  if (deadline && ranked.some((item) => Number.isFinite(minutes(item))) && !usable.length)
    return (
      'The walks I could verify would use up all ' +
      deadline +
      ' minutes before you even order. I’d grab something at the venue.'
    );
  const picks = (usable.length ? usable : ranked).slice(0, requested ?? 2);
  const preface =
    requested && picks.length < requested
      ? (picks.length === 1 ? 'Only found one with a source' : 'Only found two with sources') + '\n\n'
      : '';
  const text = picks.join('\n\n');
  return preface.length + text.length <= 950 ? preface + text : text;
}
