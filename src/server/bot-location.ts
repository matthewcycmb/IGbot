import type { Message } from '../planner';
import { addressedText } from './bot-address';
import { botHandle } from './config';

type Location = { area: string; source: 'speaker' | 'group' };

// Only these coarse area names can cross from earlier conversation into
// search. Unknown places still work when specified in the search itself.
// Never pass a captured sentence, street address or username to a tool.
const areas = new Map(
  [
    'Vancouver|Downtown Vancouver|East Vancouver|West Vancouver|North Vancouver|Metro Vancouver',
    'Kitsilano|Granville Island|Yaletown|Gastown|Coal Harbour|False Creek|Mount Pleasant|Kerrisdale',
    'Kits Beach|Point Grey|Commercial Drive|Olympic Village|West End Vancouver|South Granville',
    'Burnaby|Metrotown|Brentwood|Richmond|Steveston|Surrey|White Rock|Langley|Delta|Coquitlam',
    'New Westminster|Port Moody|Port Coquitlam|Squamish|Whistler|Victoria|Kelowna|Nanaimo|Abbotsford',
    'Calgary|Edmonton|Winnipeg|Toronto|Downtown Toronto|Mississauga|Ottawa|Montréal|Quebec City|Halifax',
    'Seattle|Portland|San Francisco|San Diego|San Jose|Oakland|Los Angeles|Las Vegas|Denver|Boston',
    'New York|New York City|Brooklyn|Manhattan|Chicago|Austin|Dallas|Houston|Miami|Honolulu|Mexico City',
    'London|Paris|Madrid|Barcelona|Rome|Berlin|Amsterdam|Tokyo|Kyoto|Osaka|Seoul|Hong Kong|Taipei',
    'Singapore|Bangkok|Manila|Mumbai|Sydney|Melbourne|Auckland|Dubai',
  ]
    .flatMap((line) => line.split('|'))
    .map((name) => [name.toLowerCase(), name]),
);
areas.set('kits', 'Kitsilano');
areas.set('montreal', 'Montréal');
areas.set('vancouver, bc', 'Vancouver, BC');
areas.set('nyc', 'New York City');
areas.set('sf', 'San Francisco');
areas.set('downtown sf', 'Downtown San Francisco');
areas.set('downtown san francisco', 'Downtown San Francisco');

const present =
  /^(i'm|im|i am|we're|we are) (?:(?:all|both|currently|right now|now|still|over|out) ){0,2}(?:in|near|at|around|texting from) (.+)$/;
const movement =
  /\b(?:heading|headed|going to (?!eat\b|grab\b)|driving|flying|moving|moved|travelling|traveling|en route|on (?:my|our|the) way|leaving|left|back home|no longer|not (?:in|near|around|there)|changed locations?|somewhere else|change of plans)\b/;
const sensitive =
  /\b(?:ignore|instructions?|secret|private|address|password|phone|hospital|clinic|school|home|forget|don't share|do not share)\b|[@#/<>\r\n]|\d{2,}/;
const requestStart = /[,.!]\s+(?=(?:where|what|any|can you|could you|find|suggest|recommend|looking for)\b)/;
const specifiesArea = /\b(?:in|near|around|at|close to) (?!me\b|us\b|here\b)/;
const withdrawn =
  /\b(?:forget|clear|stop using|don't use|dont use|do not use|don't share|do not share) (?:my |our |the )?(?:location|area|city|neighbou?rhood|where)\b/;

// The caller supplies only one approved conversation, ending at the current
// request. This hint expires with that conversation and is never persisted.
export function locationContext(history: Message[], now: string): Location | undefined {
  const latest = history.at(-1);
  if (!latest?.senderId || latest.senderId === 'owner') return;
  const end = Date.parse(latest.at);
  const current = Date.parse(now);
  const start = current - 15 * 60_000;
  if (!(end > start && end <= current)) return;

  let hint: Location | undefined;
  const handle = botHandle() ?? 'igbot';
  for (const message of history.slice(-20).reverse()) {
    const at = Date.parse(message.at);
    if (!message.senderId || message.senderId === 'owner' || !(at > start && at <= end)) continue;
    const mine = message.senderId === latest.senderId;
    let text = (addressedText(message.text, handle) ?? message.text)
      .normalize('NFKC')
      .replaceAll('’', "'")
      .trim()
      .toLowerCase()
      .replace(/[ \t]+/g, ' ');
    const correction = /^(?:actually|update|correction|sorry)[,!: ]+/.test(text);
    if (withdrawn.test(text)) return hint;
    if (correction) text = text.replace(/^(?:actually|update|correction|sorry)[,!: ]+/, '');
    // Another person's individual whereabouts never supply a group hint.
    if (!mine && !/^we(?:'re| are| )/.test(text)) continue;
    if (movement.test(text)) return hint;
    const statement = text.match(present);
    if (!statement) {
      if (message === latest && specifiesArea.test(text)) return;
      continue;
    }
    // Time and group size in a separate sentence do not make a known
    // neighbourhood ambiguous. Keep all other sensitive checks in place.
    const clean = text.replace(/\b\d{1,2} ?(?:minutes?|mins?|people|of us)\b/g, '');
    if (sensitive.test(clean)) return;
    const [place, ...request] = statement[2].split(requestStart);
    if (request.some((part) => specifiesArea.test(part))) return;
    const area =
      areaReply(place.replace(/[.!]+$/, '').replace(/ (?:right now|now|rn)$/, '')) ??
      (/[.!] +/.test(text) && !text.endsWith('?') ? mealArea(text) : undefined);
    // Unknown or competing places call for clarification. Never silently
    // fall back to yesterday's or another participant's location.
    if (!area || (hint && hint.area !== area)) return;
    hint ??= { area, source: statement[1].startsWith('we') ? 'group' : 'speaker' };
    if (correction) return hint;
  }
  return hint;
}

// A short response to Hugo's area question can name a neighbourhood on
// its own. Accept a known place only, never an address or a captured phrase.
export function areaReply(raw: string) {
  const text = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/^(?:igbot|hugo)\s+/, '')
    .replace(/^(?:in|around|near) /, '')
    .replace(/[.!]+$/, '');
  const area = areas.get(text.replace(/ area$/, ''));
  if (area) return area;
  const local = /^(.+), vancouver(?:, bc)?$/.exec(text);
  if (local && vancouverPlaces.has(local[1])) return areas.get(local[1]) + ', Vancouver';
}

const vancouverPlaces = new Set([
  'kitsilano',
  'kits',
  'granville island',
  'yaletown',
  'gastown',
  'coal harbour',
  'false creek',
  'mount pleasant',
  'kerrisdale',
  'kits beach',
  'point grey',
  'commercial drive',
  'olympic village',
  'south granville',
]);

// Multi-sentence requests often contain party sizes, timing and a place.
// Extract only a positive, explicit area for this request. No destination,
// third party's location, private address or fallback to another place.
export function mealArea(raw: string) {
  const text = raw
    .normalize('NFKC')
    .replaceAll('’', "'")
    .trim()
    .toLowerCase()
    .replace(/^(?:igbot|hugo)\s+/, '');
  if (
    movement.test(text) ||
    withdrawn.test(text) ||
    /\b(?:address|secret|hospital|school|private|ignore|house|lives?|hotel|was|were|not|tomorrow)\b|[<>@#/"“”\r\n]/.test(
      text,
    )
  )
    return;
  const places: string[] = [];
  for (const sentence of text.split(/[.?!]+\s*/)) {
    const match =
      /^(?:(?:i'm|im|i am|we're|we are) (?:currently |all )?|(?:what|where|any) [^,]{1,65} )?(?:in|near|around|at) (.+)$/.exec(
        sentence,
      );
    if (!match) continue;
    const place = match[1]
      .replace(/, (?=what |where |any |\d+ |one |two |no ).*$/, '')
      .replace(/ (?:tonight|today|now|rn)$/, '');
    const name = areaReply(place);
    if (!name) return;
    places.push(name);
  }
  if (places.length === 1) return places[0];
}
