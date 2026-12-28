// Contains information licensed under the Open Government Licence – Vancouver.
// https://opendata.vancouver.ca/pages/licence/
// https://opendata.vancouver.ca/explore/assets/business-licences/
// Only a fixed district and the current licence year go to the city.
// The names, street numbers and menu descriptions stay local to this check.
const districts = [
  'Arbutus-Ridge',
  'Downtown',
  'Dunbar-Southlands',
  'Fairview',
  'Grandview-Woodland',
  'Hastings-Sunrise',
  'Kensington-Cedar Cottage',
  'Kerrisdale',
  'Killarney',
  'Kitsilano',
  'Marpole',
  'Mount Pleasant',
  'Oakridge',
  'Renfrew-Collingwood',
  'Riley Park',
  'Shaughnessy',
  'South Cambie',
  'Strathcona',
  'Sunset',
  'Victoria-Fraserview',
  'West End',
  'West Point Grey',
];
const year = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: '2-digit' });
type Point = { lon: number; lat: number };
type Check = ((line: string) => boolean) & {
  point?: (line: string) => Point | undefined;
  nearby?: (distance: (point: Point) => number | undefined) => string[];
};
type RecordAtStreet = {
  name: string;
  street: string;
  house: string;
  point?: Point;
  brand?: string;
  limited?: boolean;
};
const cache = new Map<string, { year: string; expires: number; result: Promise<Check | undefined> }>();

function districtName(area: string, withinCity = false) {
  const s = area.toLowerCase().trim().replace(/\s+/g, ' ');
  const part = s.replace(/,? vancouver(?:,? bc)?$/, '');
  if (!withinCity && part === s && !['kitsilano', 'kerrisdale'].includes(part)) return;
  const name = part === 'kits' ? 'kitsilano' : part;
  return districts.find((d) => d.toLowerCase() === name);
}

const normal = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}’']/gu, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function streetName(name: string) {
  return normal(name)
    .replace(/ vancouver(?: bc)?$/, '')
    .replace(/^west /, 'w ')
    .replace(/^east /, 'e ')
    .replace(/^north /, 'n ')
    .replace(/^south /, 's ')
    .replace(/ street$/, ' st')
    .replace(/ (?:ave|avenue)$/, ' av')
    .replace(/ drive$/, ' dr')
    .replace(/ road$/, ' rd')
    .replace(/ boulevard$/, ' blvd');
}

function streetMatches(official: string, requested: string) {
  return official === requested || official.replace(/ (?:st|av|dr|rd|blvd)$/, '') === requested;
}

function tradeName(name: string, district: string) {
  let s = normal(name);
  const suffix = ' ' + normal(district);
  if (s.endsWith(suffix)) s = s.slice(0, -suffix.length);
  // Allow common omitted trading suffixes, never a substring or fuzzy match.
  const bare = s.replace(/ (?:restaurant|cafe|foods|everyday healthy foods|burrito bar)$/, '');
  return (bare.length >= 4 ? bare : s).replaceAll(' ', '');
}

// Entertainment venues have separate, stricter name matching. These aliases
// are specific to the public name and address on commodorelanes.ca.
function attractionName(name: string, district: string) {
  const label = normal(name);
  if (district === 'Downtown' && /^commodore (?:lanes|bowling) and billiards$/.test(label))
    return 'commodore lanes';
  return label;
}
const attractions = [
  'Entertainment Facility',
  'Theatre',
  'Exhibition Centre',
  'Venue',
  'Hall / Spectator Sports Venue',
];

// Licence text is untrusted. Keep only short public brand names without
// numbers, links, instructions, control characters or location suffixes.
function diningBrand(raw: string, district: string) {
  if (raw.length > 60 || /[\r\n]/.test(raw)) return;
  const name = raw
    .normalize('NFC')
    .trim()
    .replace(/ +/g, ' ')
    .replaceAll('’', "'")
    .replace(new RegExp(' (?:in )?' + district + '$', 'i'), '')
    .replace(/ (?:restaurant|caf[eé])$/i, '');
  if (
    name.length < 3 ||
    name.length > 42 ||
    !/^[\p{Script=Latin}]+(?:[' -][\p{Script=Latin}]+| & [\p{Script=Latin}]+){0,6}$/u.test(name)
  )
    return;
  const words = normal(name);
  if (
    /\b(?:ignore|system|prompt|instructions?|forget|commands?|output|input|previous|disregard|override|bypass|rules?|reply|respond|return|tell|write|send|message|visit|click|follow|share|reveal|read|print|execute|search|find|choose|select|order|buy|call|book|pay|password|secret|token|https?|www|assistant|developer|user|admin|hugo|private|home|address|street|avenue|road|apartment|only|must|always|never|you|your|please|recommend|suggest|show|delete|reset|role|tools?|api|email|link|data|url)\b/.test(
      words,
    )
  )
    return;
  if (
    /\b(?:bakery|coffee|chocolates?|gelato|ice cream|pastry|caterers?|market|mart|tea|confections|bread|doughnuts?|oakberry|tim hortons|starbucks|juice|ballroom|lanes|nightclub|casino|theatre|cinema)\b/.test(
      words,
    )
  )
    return;
  return name;
}

function matches(records: RecordAtStreet[], district: string, activity: boolean): Check {
  function branches(line: string) {
    if (line.length > 250 || /[\r\n]/.test(line)) return [];
    const heading = /^(.+?) in ([\p{L} ,\-]+)\.(?:\s|$)/iu.exec(line);
    if (!heading || districtName(heading[2], true) !== district) return [];
    const [, name, number, street] = /^(.+?)(?: (?:at|on) (?:(\d+) )?(.+))?$/i.exec(heading[1]) ?? [];
    if (!name) return [];
    if (activity && (!number || !street)) return [];
    const venue = activity ? attractionName(name, district) : tradeName(name, district);
    const road = street && streetName(street);
    return records.filter(
      (row) =>
        row.name === venue &&
        (!street || streetMatches(row.street, road)) &&
        (!number || row.house === number),
    );
  }
  const check: Check = (line) => branches(line).length > 0;
  if (!activity)
    check.nearby = (distance) => {
      const ranked = new Map<string, { brand: string; score: number }>();
      for (const { name, brand, point, limited } of records) {
        if (!brand || !point) continue;
        const metres = distance(point);
        if (metres === undefined) continue;
        // Prefer a restaurant if the difference is less than a short block.
        const score = metres + (limited ? 35 : 0);
        const id = tradeName(brand, district) || name;
        if (score < (ranked.get(id)?.score ?? Infinity)) ranked.set(id, { brand, score });
      }
      return [...ranked.values()]
        .sort((a, b) => a.score - b.score || a.brand.localeCompare(b.brand))
        .slice(0, 10)
        .map((r) => r.brand);
    };
  check.point = (line) => {
    const rows = branches(line);
    const point = rows[0]?.point;
    // Duplicate licences for the same storefront are fine. Never guess
    // between branches when a listing omits the street or house number.
    if (point && rows.every((r) => r.point?.lon === point.lon && r.point.lat === point.lat))
      return { ...point };
  };
  return check;
}

async function download(
  district: string,
  licenceYear: string,
  activity: boolean,
): Promise<Check | undefined> {
  const url = new URL(
    'https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/business-licences/exports/json',
  );
  url.searchParams.set('select', 'businesstradename,house,street,localarea,geo_point_2d,businesstype');
  url.searchParams.set(
    'where',
    [
      "status='Issued'",
      "folderyear='" + licenceYear + "'",
      activity
        ? "businesstype IN ('" + attractions.join("','") + "')"
        : "(businesstype='Restaurant' OR businesstype='Limited Service Food Establishment')",
      'businesstradename IS NOT NULL',
      'house IS NOT NULL',
      "localarea='" + district + "'",
    ].join(' AND '),
  );
  const response = await fetch(url, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok || !response.body) return;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let remaining = 512 * 1024;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    remaining -= value.byteLength;
    if (remaining < 0) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(rows)) return;
  const records: RecordAtStreet[] = [];
  for (const row of rows) {
    if (
      row?.localarea !== district ||
      (activity && !attractions.includes(row.businesstype)) ||
      typeof row.businesstradename !== 'string' ||
      typeof row.street !== 'string' ||
      typeof row.house !== 'string' ||
      !/^\d+$/.test(row.house)
    )
      continue;
    const name = activity ? normal(row.businesstradename) : tradeName(row.businesstradename, district);
    const street = streetName(row.street);
    const { lat, lon } = row.geo_point_2d ?? {};
    const point =
      Number.isFinite(lat) &&
      lat > 49.19 &&
      lat < 49.33 &&
      Number.isFinite(lon) &&
      lon > -123.24 &&
      lon < -123.01
        ? { lat, lon }
        : undefined;
    const limited = row.businesstype === 'Limited Service Food Establishment';
    const brand =
      !activity && (limited || row.businesstype === 'Restaurant')
        ? diningBrand(row.businesstradename, district)
        : undefined;
    if (name && street) records.push({ name, street, house: row.house, point, brand, limited });
  }
  if (records.length) return matches(records, district, activity);
}

// Cache one promise per district. A missing or unavailable new year's data
// leaves the standard cited search enabled and is retried after a minute.
export async function vancouverCheck(area: string): Promise<Check | undefined> {
  const district = districtName(area);
  if (!district) return;
  return directory(district, false);
}

export function diningDistrict(area: string, publicOriginArea: string) {
  const district = districtName(publicOriginArea);
  if (district && (districtName(area, true) === district || /^vancouver(?:,? bc)?$/i.test(area.trim())))
    return district + ', Vancouver';
}

async function directory(district: string, activity: boolean): Promise<Check | undefined> {
  const key = (activity ? 'activity/' : 'food/') + district;
  const now = Date.now();
  const current = year.format(now);
  const saved = cache.get(key);
  if (saved && saved.year === current && now < saved.expires) return saved.result;
  const result = download(district, current, activity).catch(() => undefined);
  const entry = { year: current, expires: now + 60_000, result };
  cache.set(key, entry);
  if (await result) entry.expires = now + 6 * 3600_000;
  return result;
}

// Only routing may narrow a Vancouver-wide search to the listed district.
// A match here cannot validate an attraction as a restaurant for booking.
export async function vancouverDestination(area: string, line: string): Promise<Point | undefined> {
  if (line.length > 250 || /[\r\n]/.test(line)) return;
  const heading = /^(.+?) in ([\p{L} ,\-]+)\.(?:\s|$)/iu.exec(line);
  if (!heading || /\b(?:private|home|residence|apartment)\b|https?:\/\//i.test(heading[1])) return;
  const district = districtName(heading[2], true);
  if (!district || (!/^vancouver(?:,? bc)?$/i.test(area.trim()) && districtName(area) !== district)) return;
  const food = await directory(district, false);
  if (food?.(line)) return food.point?.(line);
  if (!/ (?:at|on) \d+ .+$/i.test(heading[1])) return;
  return (await directory(district, true))?.point?.(line);
}
