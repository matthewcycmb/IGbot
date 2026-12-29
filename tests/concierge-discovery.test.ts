import assert from 'node:assert/strict';
import test from 'node:test';
import { Resolver } from 'node:dns/promises';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import { discoverBooking } from '../src/server/concierge-discovery';

test('read-only venue discovery yields only one trusted booking link without contacting it', async (t) => {
  const before = process.env;
  process.env = { ...before, HUGO_WEB_ENABLED: '1' };
  t.after(() => {
    process.env = before;
  });
  const website = 'https://www.studiocuts.ca/';
  const links: string[] = [];
  let html = '',
    addresses = ['93.184.216.34'],
    statusCode = 200;
  const dns = t.mock.method(Resolver.prototype, 'resolve4', async () => addresses);
  t.mock.method(https, 'request', (url: URL, options: RequestOptions, respond: (res: Readable) => void) => {
    links.push(url.href);
    assert.equal(options.method, 'GET');
    assert.equal(url.href, website);
    return new Writable({
      final(done) {
        respond(
          Object.assign(Readable.from([Buffer.from(html)]), {
            statusCode,
            headers: { 'content-type': 'text/html' },
          }),
        );
        done();
      },
    });
  });
  for (const [sample, expected] of [
    ['<a href="/book-now"><span>Book an appointment</span></a>', website + 'book-now'],
    ['<a href="appointments" aria-label="Book now"></a>', website + 'appointments'],
    ['<a href="https://studio.setmore.com">Book now</a>', 'https://studio.setmore.com/'],
    ['<a href="https://www.fresha.com/a/studio-cuts">Book</a>', 'https://www.fresha.com/a/studio-cuts'],
    [
      '<iframe src="https://app.acuityscheduling.com/schedule.php?owner=12345678"></iframe>',
      'https://app.acuityscheduling.com/schedule.php?owner=12345678',
    ],
    [
      '<div class="calendly-inline-widget" data-url="https://calendly.com/studio-yoga/class"></div>',
      'https://calendly.com/studio-yoga/class',
    ],
    [
      '<iframe src="https://www.opentable.ca/restref/client/?rid=123456"></iframe>',
      'https://www.opentable.ca/restref/client/?rid=123456',
    ],
    [
      '<a href="https://squareup.com/appointments/book/AbCd12345/my-studio">Book appointment</a>',
      'https://squareup.com/appointments/book/AbCd12345/my-studio',
    ],
    ['<a href="/reservations">Reserve</a><a href="/reservations">Book now</a>', website + 'reservations'],
  ]) {
    html = sample;
    const started = links.length;
    assert.equal(await discoverBooking(website), expected, sample);
    assert.equal(links.length, started + 1);
  }
  for (html of [
    '<a href="/booking">Book here</a><a href="/reservations">Reserve</a>',
    '<base href="https://elsewhere.ca/"><a href="/book">Book here</a>',
    '<a style="display:none" href="/book">book now</a>',
    '<div hidden><a href="/book">book now</a></div>',
    '<script>location="/booking"</script><form action="/booking"><button>Book</button></form>',
    '<a href="/book" onclick="pay()">Book</a>',
    '<iframe src="https://calendly.com/studio?email=user"></iframe>',
    ...[
      '/book?token=secret',
      '/book#token',
      '/cancelBooking',
      '/reservation/../booking',
      '/booking/abc%2Fdelete',
      '/booking/confirmation',
      '//studio.setmore.com/',
      'http://studio.setmore.com/',
      'https://studio.setmore.com.attacker.org/booking',
      'https://127.0.0.1/book',
      'https://unknown.ca/book',
      'https://user:pass@calendly.com/book',
      'https://www.opentable.ca/restref/client/?rid=123&next=elsewhere',
      'https://squareup.com/appointments/book/abcdef/%2e%2e',
    ].map((link) => '<a href="' + link + '">Book now</a>'),
  ])
    assert.equal(await discoverBooking(website), undefined, html);
  html = '<a href="/booking">Book now</a>';
  statusCode = 302;
  assert.equal(await discoverBooking(website), undefined);
  const count = links.length;
  addresses = ['93.184.216.34', '127.0.0.1'];
  assert.equal(await discoverBooking(website), undefined);
  const calls = dns.mock.callCount();
  for (const bad of [
    'https://127.0.0.1',
    'https://0x7f000001',
    'https://2130706433',
    'https://[::1]/',
    'https://user@www.studiocuts.ca',
    'https://www.studiocuts.ca:443',
    'https://studio.ca/../book',
    website + '?token=secret',
    website + '#auth',
    'https://subdomain.internal/',
    'https://studio.ca/login',
    'https://studio.ca/book?email=customer',
  ])
    assert.equal(await discoverBooking(bad), undefined, bad);
  delete process.env.HUGO_WEB_ENABLED;
  assert.equal(await discoverBooking(website), undefined);
  assert.equal(dns.mock.callCount(), calls);
  assert.equal(links.length, count);
});
