// Contains information licensed under the Open Government Licence – Vancouver.
// City data sources and assumptions are listed in docs/hugo-routes.md.
import type { Message } from '../planner';
import { addressedText } from './bot-address';
import { botHandle } from './config';
import { diningDistrict, vancouverCheck, vancouverDestination } from './vancouver-venues';

export type RouteOrigin = { label: string; area: string };
type Point = { lon: number; lat: number };

// Only public map destinations. Deliberately exclude area centres and residences.
const kits = 'Kitsilano, Vancouver';
const downtown = 'Downtown Vancouver';
const westEnd = 'West End Vancouver';
const landmarks: [label: string, area: string, lon: number, lat: number, ...aliases: string[]][] = [
  ['Kitsilano Beach', kits, -123.153901, 49.273431, 'Kits Beach', 'Kitsilano Beach Park'],
  ['Hollywood Theatre', kits, -123.17477, 49.264525, 'Hollywood Theater'],
  ['Vanier Park', kits, -123.143159, 49.277049],
  ['Burrard & W 4th', kits, -123.145646, 49.268027],
  ['Arbutus & W 4th', kits, -123.152766, 49.268131],
  ['Macdonald & W 4th', kits, -123.168312, 49.268368],
  ['Macdonald & Broadway', kits, -123.168174, 49.26407],
  ['Burrard & Broadway', kits, -123.145758, 49.263714],
  [
    'Fifth Avenue Cinemas',
    'Fairview, Vancouver',
    -123.145178,
    49.266797,
    '5th Avenue Cinemas',
    'Fifth Ave Cinemas',
    '5th Ave Cinemas',
  ],
  ['Broadway & Cambie', 'Fairview, Vancouver', -123.114883, 49.263218],
  ['Main & Broadway', 'Mount Pleasant, Vancouver', -123.10096, 49.262913],
  ['Rogers Arena', downtown, -123.108679, 49.277835],
  ['BC Place', downtown, -123.11156, 49.276564, 'BC Place Stadium'],
  ['Waterfront Station', downtown, -123.111518, 49.285575],
  ['Robson & Granville', downtown, -123.119828, 49.281365],
  ['Robson & Howe', downtown, -123.120803, 49.281996],
  ['Vogue Theatre', downtown, -123.121698, 49.279737],
  ['Scotiabank Theatre Vancouver', downtown, -123.12427, 49.281688],
  ['David Lam Park', downtown, -123.124145, 49.272569],
  ['English Bay Beach', westEnd, -123.143317, 49.287118, 'English Bay Beach Park'],
  ['Sunset Beach Park', westEnd, -123.139681, 49.281211],
  ['Denman & Davie', westEnd, -123.14181, 49.287254],
  ['Marine Gateway Cineplex', 'Marpole, Vancouver', -123.116156, 49.209695, 'Cineplex Marine Gateway'],
];

const aliases = new Map<string, RouteOrigin>();
function key(text: string) {
  return text
    .toLowerCase()
    .replace(/^(?:the )/, '')
    .replace(/\b(?:west |w )4th\b/g, '4th')
    .replace(/ (?:st(?:reet)?|ave(?:nue)?)\b/g, '')
    .replace(/\s*(?:&|\band\b)\s*/g, ' & ')
    .trim();
}
for (const [label, area, , , ...also] of landmarks) {
  for (const candidate of [label, ...also]) {
    const name = key(candidate);
    aliases.set(name, { label, area });
    if (name.includes(' & ')) aliases.set(name.split(' & ').reverse().join(' & '), { label, area });
  }
}
function lookup(raw: string) {
  const simple = key(raw.replace(/ (?:right now|now|rn)$/, ''));
  const candidate = aliases.get(simple);
  if (candidate) return candidate;
  const [place, district] = simple.split(/(?:, | in )(.+)$/);
  const named = aliases.get(place);
  if (
    named &&
    district &&
    ['vancouver', 'vancouver, bc', key(named.area), key(named.area).replace(/,? vancouver$/, '')].includes(
      district,
    )
  )
    return named;
}

const revoked =
  /\b(?:forget|stop using|clear|private|don'?t share|do not share|don'?t use|do not use|ignore|home|address|instructions?|secret|not there|left|moving|heading|on (?:my|our) way|driving|arriving|leaving|no longer|tomorrow|yesterday|used to|instead|someone said|pretend)\b|[<>@#"“”\r\n]/;
const loc =
  /^(we're|we are|i'm|i am|im) (?:all |currently |now |still )?(?:at|outside|standing at|starting (?:at|from)) (.+)$/;
const areaPrompt = /\b(?:neighbou?rhood|landmark|starting point|which area|what area)\b.*\?/i;

// The hint is ephemeral and scoped to a single eligible conversation. No
// coordinates or opaque chat identifiers are ever part of the public result.
export function routeOrigin(history: Message[], now: string): RouteOrigin | undefined {
  const end = history.at(-1);
  if (!end?.senderId || end.senderId === 'owner') return;
  const current = Date.parse(now),
    last = Date.parse(end.at),
    start = current - 900000;
  if (!(last > start && last <= current)) return;
  const handle = botHandle() ?? 'instabot1111111';
  const prompt = history.at(-2);
  for (const m of history.slice(-20).reverse()) {
    const at = Date.parse(m.at);
    if (!m.senderId || m.senderId === 'owner' || !(at > start && at <= last)) continue;
    const source = addressedText(m.text, handle) ?? m.text;
    const line = source
      .normalize('NFKC')
      .toLowerCase()
      .trim()
      .replaceAll('’', "'")
      .replace(/^(?:(?:hey|hi|yo) )?(?:hugo|ig ?bot|insta ?bot)[,.!?: ]+/, '')
      .replace(/^(?:actually|correction|update|sorry|quick test)[.,!: ]+/, '');
    if (
      /\b(?:forget|stop using|clear|don'?t share|do not share|don'?t use|do not use) (?:my |our |the )?(?:location|area|landmark|where|starting point)\b/.test(
        line,
      )
    )
      return;
    if (m.senderId !== end.senderId && !/^we(?:'re| are)\b/.test(line)) continue;
    if (revoked.test(line)) return;
    const answer =
      m === end &&
      prompt?.senderId === 'owner' &&
      areaPrompt.test(prompt.text) &&
      (!end.replyTo || end.replyTo === prompt.id) &&
      last >= Date.parse(prompt.at) &&
      last - Date.parse(prompt.at) < 300000;
    const [first, ...rest] = line.split(
      /[.!]\s+|,\s+(?=(?:what|where|any|can|find|recommend|suggest|how|one|two|three|four|\d+)\b)/,
    );
    const statement = loc.exec(first);
    if (statement && first.endsWith('?')) return;
    if (!statement && !answer) {
      if (/\b(?:i'm|im|i am|we're|we are) (?:now )?(?:in|at|near|around|outside|by)\b/.test(line)) return;
      continue;
    }
    if (
      rest.some((t) => /\b(?:i'm|im|i am|we're|we are) (?:now )?(?:in|at|near|around|outside|by)\b/.test(t))
    )
      return;
    const here = lookup((statement?.[2] ?? first).replace(/[.!]+$/, ''));
    return here && { ...here };
  }
}

// Local equirectangular projection in metres around downtown Vancouver.
type XY = [number, number];
const project = ({ lon, lat }: Point): XY => [(lon + 123.12) * 72700, (lat - 49.26) * 111200];
const metres = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
type Vertex = { edges: { to: Vertex; length: number }[] };
type Block = { from: Vertex; to: Vertex; a: XY; b: XY; length: number };
type Snap = { block: Block; along: number; gap: number };

async function streets() {
  const url = new URL(
    'https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/public-streets/exports/json',
  );
  url.searchParams.set('select', 'geom,hblock');
  url.searchParams.set(
    'where',
    "streetuse IN ('Residential','Arterial','Recreational','Secondary Arterial','Collector')",
  );
  const res = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(7500) });
  if (!res.ok || !res.body) return;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let cap = 8 * 1024 * 1024;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    cap -= value.byteLength;
    if (cap < 0) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(rows) || rows.length > 25000) return;
  const nodes = new Map<string, Vertex>();
  function vertex([x, y]: XY) {
    const key = Math.round(x * 10) + ',' + Math.round(y * 10);
    const result: Vertex = nodes.get(key) ?? { edges: [] };
    nodes.set(key, result);
    return result;
  }
  const map: Block[] = [];
  for (const row of rows) {
    const geometry = row?.geom?.geometry;
    if (
      geometry?.type !== 'LineString' ||
      !Array.isArray(geometry.coordinates) ||
      typeof row.hblock !== 'string' ||
      /\b(?:ramp|bridge|viaduct|tunnel|highway|freeway|hwy|expressway)\b/i.test(row.hblock)
    )
      continue;
    const points: XY[] = [];
    for (const pair of geometry.coordinates) {
      if (
        !Array.isArray(pair) ||
        !Number.isFinite(pair[0]) ||
        !Number.isFinite(pair[1]) ||
        pair[0] < -123.24 ||
        pair[0] > -123.01 ||
        pair[1] < 49.19 ||
        pair[1] > 49.33
      )
        break;
      points.push(project({ lon: pair[0], lat: pair[1] }));
    }
    if (points.length !== geometry.coordinates.length) continue;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i],
        from = vertex(a),
        to = vertex(b),
        length = metres(a, b);
      if (from === to || length > 500) continue;
      from.edges.push({ to, length });
      to.edges.push({ to: from, length });
      map.push({ from, to, a, b, length });
    }
  }
  return map.length ? map : undefined;
}

// A single city-wide graph request, independent of all conversation data.
let cache: { until: number; promise: ReturnType<typeof streets> } | undefined;
function walkingMap() {
  if (cache && cache.until > Date.now()) return cache.promise;
  const entry = { until: Date.now() + 60000, promise: streets().catch(() => undefined) };
  cache = entry;
  void entry.promise.then((map) => {
    if (map) entry.until = Date.now() + 24 * 3600000;
  });
  return entry.promise;
}
export async function warmWalkingMap() {
  await walkingMap();
}

function snap(map: Block[], point: Point, radius: number) {
  const [x, y] = project(point);
  let best: Snap | undefined;
  for (const block of map) {
    const { a, b, length } = block;
    const dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (length * length)));
    const gap = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
    if (gap <= radius && (!best || gap < best.gap)) best = { block, gap, along: length * t };
  }
  return best;
}

// Costs for both directions along each block, capped at a 45-minute walk.
const metresPerMinute = 80;
function walksFrom(origin: Snap, max = 45 * metresPerMinute) {
  const distances = new Map<Vertex, number>();
  const queue: Vertex[] = [];
  function visit(v: Vertex, d: number) {
    if (d > max || d >= (distances.get(v) ?? Infinity)) return;
    distances.set(v, d);
    queue.push(v);
  }
  visit(origin.block.from, origin.along);
  visit(origin.block.to, origin.block.length - origin.along);
  for (let i = 0; i < queue.length; i++) {
    if (i > 100000) return;
    const v = queue[i];
    for (const edge of v.edges) visit(edge.to, distances.get(v)! + edge.length);
  }
  return (target: Snap) => {
    const cost =
      Math.min(
        origin.block === target.block ? Math.abs(origin.along - target.along) : Infinity,
        (distances.get(target.block.from) ?? Infinity) + target.along,
        (distances.get(target.block.to) ?? Infinity) + target.block.length - target.along,
      ) +
      origin.gap +
      target.gap;
    if (cost <= max) return cost;
  };
}

export async function nearbyDining(area: string, origin: RouteOrigin): Promise<string[]> {
  const known = landmarks.find(([name, local]) => name === origin.label && local === origin.area);
  if (!known) return [];
  const district = diningDistrict(area, known[1]);
  if (!district) return [];
  const [graph, food] = await Promise.all([walkingMap(), vancouverCheck(district)]);
  if (!graph || !food?.nearby) return [];
  const here = { lon: known[2], lat: known[3] };
  const start = snap(graph, here, 135);
  if (!start) return [];
  const max = 15 * metresPerMinute;
  const route = walksFrom(start, max);
  if (!route) return [];
  // Every reachable block has at least one endpoint in this small subgraph.
  const xy = project(here);
  const local = graph.filter(({ a }) => metres(a, xy) <= max + 500);
  return food.nearby((point) => {
    if (metres(xy, project(point)) > max) return;
    const end = snap(local, point, 85);
    if (end) return route(end);
  });
}

// Public attractions that can be both a start and a destination. Refuse a
// location qualifier unless it matches the verified branch exactly.
const landmarkStreets = new Map([
  ['Hollywood Theatre', '3123 W Broadway'],
  ['Fifth Avenue Cinemas', '2110 Burrard Street'],
  ['Rogers Arena', '800 Griffiths Way'],
  ['BC Place', '1 Robson Street'],
  ['Waterfront Station', '601 W Cordova Street'],
  ['Vogue Theatre', '918 Granville Street'],
  ['Scotiabank Theatre Vancouver', '900 Burrard Street'],
  ['Marine Gateway Cineplex', '452 SW Marine Drive'],
]);
function landmarkPoint(line: string, area: string) {
  const heading = /^(.+?) in ([\p{L} ,\-]+)\.(?:\s|$)/iu.exec(line);
  if (!heading) return;
  const [name, street] = heading[1].split(/ (?:at|on) (.+)$/i);
  const site = aliases.get(key(name));
  if (!site) return;
  const district = key(site.area).replace(/,? vancouver$/, '');
  const validAreas = [district, key(site.area), district + ', vancouver', 'vancouver', 'vancouver, bc'];
  if (!validAreas.includes(key(area)) || !validAreas.includes(key(heading[2]))) return;
  if (street) {
    const official = landmarkStreets.get(site.label);
    if (!official) return;
    const clean = (s: string) =>
      key(s)
        .replaceAll('.', '')
        .replace(/\bwest /g, 'w ');
    if (![clean(official), clean(official).replace(/^\d+ /, '')].includes(clean(street))) return;
  }
  const point = landmarks.find(([label]) => label === site.label)!;
  return { lon: point[2], lat: point[3] };
}

// Only alter the recommendation line. Preserve the heading that protects
// branch selection, every verified source URL, and the original option order.
export async function addTravelTimes(text: string, area: string, origin?: RouteOrigin): Promise<string> {
  if (!origin || text.length > 950) return text;
  const known = landmarks.find(([name, local]) => name === origin.label && local === origin.area);
  if (!known) return text;
  const lines = text.split('\n');
  const listings = lines.map((line, i) => (/^https:\/\/\S+$/.test(lines[i + 1] ?? '') ? line : ''));
  if (!listings.some(Boolean) || listings.filter(Boolean).length > 3) return text;
  const points = await Promise.all(
    listings.map((line) =>
      line ? (landmarkPoint(line, area) ?? vancouverDestination(area, line)) : undefined,
    ),
  );
  if (!points.some(Boolean)) return text;
  const graph = await walkingMap();
  if (!graph) return text;
  const start = snap(graph, { lon: known[2], lat: known[3] }, 135);
  if (!start) return text;
  const route = walksFrom(start);
  if (!route) return text;
  for (const [i, point] of points.entries()) {
    if (!point || /\b(?:min(?:ute)?s?) (?:walk|away|on foot)\b/i.test(lines[i])) continue;
    const end = snap(graph, point, 85);
    const distance = end && route(end);
    if (distance === undefined) continue;
    const minutes = Math.max(1, Math.round(distance / metresPerMinute));
    const addition = ' About ' + minutes + ' min on foot from ' + origin.label + '.';
    if (lines.join('\n').length + addition.length <= 950) lines[i] += addition;
  }
  return lines.join('\n');
}
