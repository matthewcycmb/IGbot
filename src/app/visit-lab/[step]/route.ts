import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { appointmentInstant } from '../../../server/appointment-plan';
import { localZone } from '../../../zone';

// Production smoke test only. There is no inventory, customer or calendar.
// Every page identifies the exercise. Even a direct POST with real contact
// details is rejected, and no request is forwarded to any other service.
type Context = { params: Promise<{ step: string }> };
function page(body: string, receipt = false) {
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cove Studio · Practice only</title></head><body><main' +
      (receipt ? ' data-hugo-practice="v1"' : '') +
      '><p>Practice only</p><h1>Cove Studio in Vancouver</h1>' +
      body +
      '</main></body></html>',
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'X-Robots-Tag': 'noindex, nofollow',
      },
    },
  );
}
const bad = () => new Response(null, { status: 400 });
function openings() {
  const zone = 'America/Vancouver';
  const tomorrow = Temporal.Now.plainDateISO(localZone(zone, new Date().toISOString())).add({ days: 1 });
  return [0, 1, 2].flatMap((i) =>
    [11, 15, 16].map((h) => {
      const date = tomorrow.add({ days: i }).toString();
      const start = appointmentInstant(date, h + ':00', zone)!;
      const time = (h > 12 ? h - 12 : h) + (h > 12 ? 'pm' : 'am');
      const label =
        new Date(start).toLocaleDateString('en-US', {
          timeZone: localZone(zone, start),
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }) +
        ' at ' +
        time;
      return { start, date, time, display: '<time datetime="' + start + '">' + label + '</time>' };
    }),
  );
}
export async function GET(req: Request, { params }: Context) {
  const { step } = await params;
  const u = new URL(req.url);
  if (step !== 'details' && u.search) return bad();
  switch (step) {
    case 'studio':
      return page('<p>Choose a service and a time.</p><a href="/visit-lab/services">Book an appointment</a>');
    case 'services':
      return page(
        '<p><a href="/visit-lab/colour">Colour</a></p><p><a href="/visit-lab/times">Haircut</a></p>',
      );
    case 'times':
      return page(
        '<h2>Haircut</h2>' +
          openings()
            .map(
              ({ start, display }) =>
                '<p><a href="/visit-lab/details?slot=' +
                encodeURIComponent(start) +
                '">' +
                display +
                ' · $25 CAD</a></p>',
            )
            .join(''),
      );
    case 'details': {
      const chosen = openings().find((o) => o.start === u.searchParams.get('slot'));
      if (!chosen || u.searchParams.size !== 1) return bad();
      return page(
        '<p>Haircut · $25 CAD</p>' +
          chosen.display +
          '<p>Pay at the venue. No deposit.</p>' +
          '<form method="post" action="/visit-lab/reserve"><input type="hidden" name="service" value="haircut"><input type="hidden" name="slot" value="' +
          chosen.start +
          '">' +
          '<input type="hidden" name="price_cents" value="2500"><input type="hidden" name="currency" value="CAD">' +
          '<label>Full name <input required name="full_name"></label><label>Phone number <input required type="tel" name="guest_phone"></label><button>Confirm booking</button></form>',
      );
    }
    default:
      return new Response(null, { status: 404 });
  }
}
export async function POST(req: Request, { params }: Context) {
  const id = req.headers.get('idempotency-key');
  const bytes = Number(req.headers.get('content-length'));
  if (
    (await params).step !== 'reserve' ||
    new URL(req.url).search ||
    !id ||
    !/^[\da-f-]{36}$/.test(id) ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    bytes > 512 ||
    req.headers.get('content-type') !== 'application/x-www-form-urlencoded'
  )
    return bad();
  const fields = new URLSearchParams(await req.text());
  const slot = openings().find((o) => o.start === fields.get('slot'));
  if (
    !slot ||
    fields.size !== 6 ||
    fields.get('service') !== 'haircut' ||
    fields.get('price_cents') !== '2500' ||
    fields.get('currency') !== 'CAD' ||
    fields.get('full_name') !== 'Hugo Tester' ||
    fields.get('guest_phone') !== '+12025550148'
  )
    return bad();
  const ref =
    'HX' +
    createHash('sha256')
      .update(id + slot.start)
      .digest('hex')
      .slice(0, 18)
      .toUpperCase();
  return page(
    '<p>Booking confirmed. Reference: ' +
      ref +
      '.</p><p>Haircut on ' +
      slot.date +
      ' at ' +
      slot.time +
      '. $25 CAD.</p>',
    true,
  );
}
