import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../../../../zone';

// Stateless merchant fixtures. No calendars, customer records, payments or
// reservations are connected to these pages, including in production.
const base = 'https://hugo-instagram.vercel.app/guest/';
const shops = {
  cedar: { name: 'Cedar Studio', service: 'haircut', minutes: 30, price: 25, times: ['15:00', '16:00'] },
  birch: { name: 'Birch Bistro', service: 'table', minutes: 60, price: 0, times: ['18:00', '19:30'] },
  fern: { name: 'Fern Cycles', service: 'bike repair', minutes: 45, price: 35, times: ['14:00', '15:30'] },
};
type Shop = keyof typeof shops;
type Context = { params: Promise<{ shop: string; step: string }> };
const known = (shop: string): shop is Shop => Object.hasOwn(shops, shop);
const failure = (status = 400) => new Response(null, { status });

function page(content: string, metadata = '') {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Hugo practice site</title>${metadata}</head>
    <body><main data-hugo-practice="v1">
    <p><strong>Practice only.</strong> Fictional business. No money changes hands. No real reservations.</p>
    ${content}</main></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy':
          "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      },
    },
  );
}

function services(shop: Shop) {
  const { name, service, minutes } = shops[shop];
  const data = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name,
    address: { addressLocality: 'Vancouver' },
    potentialAction: {
      '@type': 'ReserveAction',
      target: base + shop + '/book',
      object: { '@type': 'Service', name: service, duration: 'PT' + minutes + 'M' },
    },
  };
  return page(
    `<h1>${name}, Vancouver</h1><a href="/guest/${shop}/slots">Book ${service}</a>`,
    `<meta name="hugo-guest-booking" content="v1"><script type="application/ld+json">${JSON.stringify(data)}</script>`,
  );
}

function summary(shop: Shop, date: string, party?: string) {
  const { name, service, minutes, price } = shops[shop];
  return `<h1>${name}, Vancouver</h1><p>${service}${party ? ' for ' + party : ''} · ${date} · ${minutes} minutes · CAD $${price}</p>`;
}

function slots(shop: Shop, date: string, party?: string) {
  const { times } = shops[shop];
  const controls =
    shop === 'cedar'
      ? `<label>Time <select required name="slot">${times.map((time) => `<option value="${time}">${time}</option>`).join('')}</select></label><button type="submit">Book</button>`
      : times
          .map((time) =>
            shop === 'birch'
              ? `<label><input type="radio" name="slot" value="${time}" required>${time}</label>`
              : `<button type="submit" name="slot" value="${time}">Book ${time}</button>`,
          )
          .join('') + (shop === 'birch' ? '<button type="submit">Reserve</button>' : '');
  return page(`${summary(shop, date, party)}
    <p>No deposit. No fees. Use fictional details only.</p>
    <form method="post" action="/guest/${shop}/book" autocomplete="off">
    <input type="hidden" name="date" value="${date}">
    ${party ? `<input type="hidden" name="party_size" value="${party}">` : ''}
    <label>Name <input type="text" name="name" required></label>
    <label>Phone <input type="tel" name="phone" required></label>
    ${controls}</form>`);
}

export async function GET(req: Request, { params }: Context) {
  const { shop, step } = await params;
  if (!known(shop)) return failure(404);
  const q = new URL(req.url).searchParams;
  if (step === 'services') return q.size ? failure() : services(shop);
  if (step !== 'slots') return failure(404);
  if (q.size && (q.getAll('date').length !== 1 || q.size !== (shop === 'birch' ? 2 : 1))) return failure();
  const date =
    q.get('date') ??
    Temporal.Now.plainDateISO(localZone('America/Vancouver', new Date().toISOString()))
      .add({ days: 1 })
      .toString();
  const party = shop === 'birch' ? (q.size ? q.get('party_size') : '2') : undefined;
  if (
    !z.iso.date().safeParse(date).success ||
    party === null ||
    (party !== undefined && !/^[1-8]$/.test(party))
  )
    return failure();
  return slots(shop, date, party);
}

async function readFields(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let remaining = 512;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    if ((remaining -= value.length) < 0) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
}

export async function POST(req: Request, { params }: Context) {
  const { shop, step } = await params;
  if (!known(shop) || step !== 'book') return failure(404);
  const key = req.headers.get('idempotency-key');
  if (
    new URL(req.url).search ||
    !z.uuidv4().safeParse(key).success ||
    !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get('content-type') ?? '')
  )
    return failure();
  const fields = await readFields(req).catch(() => undefined);
  if (
    !fields ||
    fields.size !== (shop === 'birch' ? 5 : 4) ||
    fields.get('name') !== 'Hugo Tester' ||
    fields.get('phone') !== '+12025550148'
  )
    return failure();
  const date = fields.get('date'),
    time = fields.get('slot');
  const party = shop === 'birch' ? fields.get('party_size') : undefined;
  if (
    !date ||
    !z.iso.date().safeParse(date).success ||
    !time ||
    !shops[shop].times.includes(time) ||
    party === null ||
    (party !== undefined && !/^[1-8]$/.test(party))
  )
    return failure();
  // Identical submissions return the same practice receipt across workers.
  const ref =
    'HX' +
    createHash('sha256')
      .update(JSON.stringify([key, shop, date, time, party]))
      .digest('hex')
      .slice(0, 20)
      .toUpperCase();
  return page(
    `${summary(shop, date, party)}<p>Practice booking confirmed at ${time}.</p><p>Confirmation #${ref}</p>`,
  );
}
