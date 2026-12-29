import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { chromium, type BrowserContextOptions, type Page } from 'playwright';
import {
  bookConciergeSlot,
  conciergeReady,
  conciergeVenues,
  confirmation,
  findConciergeSlots,
  guestReader,
  type ConciergeVenue,
} from '../src/server/concierge-browser';

const studio: ConciergeVenue = {
  id: 'studio',
  name: 'Sample Studio',
  area: 'Coquitlam',
  service: 'yoga',
  staff: 'Lee',
  url: 'https://studio.example.com/availability',
  submitUrl: 'https://studio.example.com/book',
  durationMinutes: 45,
  currency: 'CAD',
  timeZone: 'America/Vancouver',
};
const cafe: ConciergeVenue = {
  ...studio,
  id: 'restaurant',
  name: 'Sample Bistro',
  service: 'restaurant',
  staff: undefined,
  url: 'https://cafe.example.com/reservations',
  submitUrl: undefined,
};
delete cafe.staff;
delete cafe.submitUrl;
const studioHome: ConciergeVenue = {
  ...studio,
  navigate: true,
  url: 'https://studio.samplefixtures.ca/',
  submitUrl: 'https://studio.samplefixtures.ca/book',
};
const cafeHome: ConciergeVenue = {
  ...cafe,
  navigate: true,
  url: 'https://cafe.samplefixtures.ca/',
  submitUrl: 'https://cafe.samplefixtures.ca/reservations',
};
const guestStudio: ConciergeVenue = { ...studioHome, discoverSubmit: true };
delete guestStudio.submitUrl;
const range = { from: '2099-01-02T20:00:00.000Z', until: '2099-01-03T00:00:00.000Z' };
const start = '2099-01-02T22:00:00.000Z';
const contact = { name: 'Casey Vale', phone: '+16045550123' };
const projectId = '228c1c19-3b96-4af5-9742-2c3343d386df';
function configure(t: TestContext) {
  const old = process.env;
  process.env = {
    ...old,
    HUGO_CLOUD: '1',
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: 'fictional-private-test-key',
    HUGO_WEB_ENABLED: '1',
    HUGO_BROWSER_USE_ENABLED: '0',
    HUGO_WEB_RENDER_HOSTS: '',
    HUGO_CONCIERGE: '1',
    HUGO_CONCIERGE_VENUES: JSON.stringify([studio, cafe]),
    DEBUG: '',
    PWDEBUG: '',
    NODE_DEBUG: '',
    NODE_TLS_REJECT_UNAUTHORIZED: '1',
  };
  t.after(() => {
    process.env = old;
  });
}
test('an approved URL, same-origin endpoint, service, credentials and full matching config are mandatory', async (t) => {
  configure(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('No external requests'));
  const dns = t.mock.method(Resolver.prototype, 'resolve4', () => assert.fail('No DNS'));
  assert.deepEqual(conciergeVenues(), [studio, cafe]);
  assert(conciergeReady(studio));
  for (const forged of [
    { ...studio, service: 'other' },
    { ...studio, staff: 'Alex' },
    { ...studio, submitUrl: cafe.url },
    { ...cafe, area: 'Vancouver' },
  ]) {
    assert(!conciergeReady(forged));
    await assert.rejects(findConciergeSlots(forged, range));
  }
  await assert.rejects(findConciergeSlots(cafe, range));
  await assert.rejects(findConciergeSlots(cafe, range, 2.5));
  await assert.rejects(findConciergeSlots(studio, range, 2));
  process.env.HUGO_CONCIERGE = '0';
  assert(!conciergeReady(studio));
  process.env.HUGO_CONCIERGE = '1';
  for (const settings of [
    [studio, studio],
    [{ ...studio, submitUrl: cafe.url }],
    [{ ...studio, navigate: true, submitUrl: cafe.url }],
    [{ ...cafe, navigate: true }],
    [{ ...studio, navigate: 'true' }],
    [{ ...guestStudio, navigate: false }],
    [{ ...guestStudio, discoverSubmit: 'yes' }],
    [{ ...guestStudio, submitUrl: studioHome.submitUrl }],
    [{ ...studio, url: 'https://127.0.0.1/booking' }],
    [{ ...studio, url: studio.url + '?token=abc' }],
  ]) {
    process.env.HUGO_CONCIERGE_VENUES = JSON.stringify(settings);
    assert(!conciergeReady());
  }
  const home = studioHome;
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([home, cafe]);
  process.env.HUGO_WEB_AGENT = '0';
  assert.deepEqual(conciergeVenues(), [cafe]);
  await assert.rejects(findConciergeSlots(home, range));
  process.env.HUGO_WEB_AGENT = '1';
  assert.deepEqual(conciergeVenues(), [home, cafe]);
  await assert.rejects(findConciergeSlots({ ...home, navigate: false }, range));
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([guestStudio]);
  assert(conciergeReady(guestStudio));
  assert(!conciergeReady(home));
  process.env.HUGO_WEB_AGENT = '0';
  assert(!conciergeReady(guestStudio));
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([studio]);
  delete process.env.BROWSERBASE_API_KEY;
  assert(!conciergeReady(studio));
  assert.equal(fetch.mock.callCount() + dns.mock.callCount(), 0);
});

const html = `<!doctype html><html><head><title>Booking</title><script src="/app.js"></script></head>
<body><main><h2>Sample Studio, Coquitlam</h2>
<p>Yoga with Lee · January 2, 2099 · 45 minutes</p>
<p>Pay at the studio. No deposit. No fees.</p>
<form method="POST" action="/book">
<input type="hidden" name="date" value="2099-01-02">
<label>Choose a time<select name="appointment_time" required>
<option disabled value="">Select a time</option>
<option value="15:00">3:00 pm · CAD $25</option>
<option value="15:30" disabled>3:30pm · CAD $25</option>
<option value="16:00">4pm - $30.50 CAD</option>
</select></label>
<label>Full name<input required name="full_name"></label>
<label>Phone <input name="mobile" type="tel" required></label>
<button type="submit"><span>Confirm appointment</span></button></form></main></body></html>`;
const receipt =
  '<h2>Booking confirmed</h2><p>Sample Studio, Coquitlam · Yoga with Lee · 2099-01-02 at 3pm · CAD $25.00</p><p>Confirmation #STU-19</p>';
const grid = html
  .replace('<script src="/app.js"></script>', '')
  .replace(/<label>Choose a time[\s\S]*?<\/select><\/label>/, '')
  .replace(
    '<button type="submit"><span>Confirm appointment</span></button>',
    `<fieldset><legend>Choose a time</legend>
     <button type="submit" name="appointment_time" value="15:00">Book 3pm · CAD $25</button>
     <button type="submit" name="appointment_time" value="15:30" disabled>Book 3:30 pm · CAD $25</button>
     <button type="submit" name="appointment_time" value="16:00">Book <time datetime="2099-01-02T16:00:00-07:00">4pm</time> · <span>CAD $30.50</span></button>
     </fieldset>`,
  );
const offer = { id: 'a'.repeat(64), start, priceCents: 2500 };
test('receipt identity must match every explicit summary field, including the submitted guest', () => {
  const check = (extra: string) => confirmation(receipt + extra, studio, offer, undefined, contact);
  assert.equal(
    check(
      '<p>Guest name: Casey Vale</p><p>Mobile: (604) 555-0123</p><p>Stylist: Lee</p><p>Location: Coquitlam</p>',
    ),
    'STU-19',
  );
  assert.equal(check('<div>Booked under the name of <b>CASEY VALE</b></div>'), 'STU-19');
  assert.equal(check('<p>Confirmation sent by email.</p>'), 'STU-19');
  for (const detail of [
    'Location: Richmond',
    'Venue: Another Studio',
    'Stylist: Nora instead of Lee',
    'Instructor: Lee Smith',
    'Yoga with Nora',
    'Service: Massage',
    'Guest: Casey Vale Jr',
    'Booked under an unrelated guest',
    'Booked under: Sam Vale',
    'Reservation under the name of Sam Vale',
    'Contact name: Sam Vale',
    'Name: Sam Vale',
    '<span>Guest</span><br>Sam Vale',
    'Guest name: Casey Vale</p><p>Customer: Sam Vale',
    'Phone number: 604-555-0124',
    'Guest phone: 6045550123</p><p>Mobile: 6045550199',
  ])
    assert.throws(() => check('<p>' + detail + '</p>'), /Unverified booking page/, detail);
  assert.throws(() => confirmation(receipt + '<p>Guest: Casey Vale</p>', studio, offer));
});

test('a reference cannot override demo, reversed or incomplete bookings', () => {
  assert.throws(() => confirmation('<title>Demo mode</title>' + receipt, studio, offer));
  for (const detail of [
    'Verification required by email',
    'Check your inbox to confirm your appointment',
    'Please confirm your email address',
    'Email verification needed',
    'Confirmation was revoked',
    'Your appointment was reversed',
    'This booking was voided',
    'Unpaid balance',
    'This is a demo only',
    'Demonstration',
    'Simulation mode',
    'Test booking',
    'Sandbox',
    'This is a pre&#x200b;view',
  ])
    assert.throws(
      () => confirmation(receipt + '<p>' + detail + '</p>', studio, offer),
      /Unverified booking page/,
      detail,
    );
  for (const ref of ['0', 'N-A', 'unknown', 'waiting', 'DEMO-123'])
    assert.throws(() => confirmation(receipt.replace('STU-19', ref), studio, offer));
});

const restaurant = `<h1>Sample Bistro — Coquitlam</h1>
<h2>Table for 2 guests, 2099-01-02</h2>
<p>Pay at the restaurant. No deposit, booking fee, cancellation fee or no-show fee.</p>
<form action="/reservations" method="post">
<input type="hidden" name="party_size" value="2">
<label for="three"><time datetime="2099-01-02T15:00:00-07:00">3:00 PM</time> · $0 CAD</label>
<input type="radio" name="slot_id" id="three" value="ref3">
<label><input type="radio" name="slot_id" value="ref5">5:00 PM · $0 CAD</label>
<label>Name <input name="guest_name" required></label>
<label>Phone <input name="phone_number" type="tel" required></label>
<input type="submit" value="Reserve a table">
</form>`;
const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
test(
  'real Chromium rehearses only the verified action, with offline merchant, Browserbase and DNS fixtures',
  { skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG },
  async (t) => {
    configure(t);
    let dropped = false,
      pageHTML = html,
      confirmation = receipt,
      privateAddress = false;
    let sessions = 0,
      releases = 0,
      claims = 0;
    const submissions: { body: string; endpoint: string }[] = [];
    const lookups: string[] = [];
    const pages = new Map<string, string>();
    const clicks: string[] = [];
    t.mock.method(Resolver.prototype, 'resolve4', async () => [
      privateAddress ? '127.0.0.1' : '93.184.216.34',
    ]);
    t.mock.method(https, 'request', (url: URL, options: RequestOptions, respond: (res: Readable) => void) => {
      let body = '';
      return new Writable({
        write(chunk, _, done) {
          body += chunk.toString();
          done();
        },
        final(done) {
          const post = options.method === 'POST';
          if (post) {
            submissions.push({ body, endpoint: url.href });
            assert((options.headers as Record<string, string>)['Idempotency-Key']);
          } else lookups.push(url.href);
          respond(
            Object.assign(
              Readable.from([
                Buffer.from(post ? confirmation : pages.size ? (pages.get(url.href) ?? '') : pageHTML),
              ]),
              {
                statusCode: post && dropped ? 503 : 200,
                headers: { 'content-type': 'text/html' },
              },
            ),
          );
          done();
        },
      });
    });
    const id = '8d9553cf-3fe6-4961-8770-a3e83ecc9382';
    const api = 'https://api.browserbase.com/v1/sessions';
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (url === api + '/' + id) {
        releases++;
        return Response.json({});
      }
      assert.equal(url, api);
      const settings = JSON.parse(String(init.body)).browserSettings;
      const domain = pages.size ? 'samplefixtures.ca' : 'example.com';
      assert.deepEqual(settings.allowedDomains, [
        (pageHTML.includes('Sample Bistro') ? 'cafe.' : 'studio.') + domain,
      ]);
      assert.equal(settings.recordSession, false);
      assert.equal(settings.logSession, false);
      sessions++;
      return Response.json({
        id,
        projectId,
        region: 'us-west-2',
        status: 'RUNNING',
        keepAlive: false,
        connectUrl: 'wss://connect.usw2.browserbase.com/?signingKey=synthetic',
      });
    });
    const browser = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    t.mock.method(chromium, 'connectOverCDP', async () => {
      let page: Page;
      return {
        async newPage(opts: BrowserContextOptions) {
          assert(
            opts.offline &&
              !opts.javaScriptEnabled &&
              !opts.acceptDownloads &&
              opts.serviceWorkers === 'block',
          );
          page = await browser.newPage(opts);
          page.on('request', (req) => {
            if (req.method() === 'POST') clicks.push(req.postData() ?? '');
          });
          return page;
        },
        async close() {
          await page?.context().close();
        },
      };
    });
    const claim = async () => {
      claims++;
      return true;
    };
    const slots = await findConciergeSlots(studio, range);
    assert.deepEqual(
      slots.map((s) => [s.start, s.priceCents]),
      [
        [start, 2500],
        ['2099-01-02T23:00:00.000Z', 3050],
      ],
    );
    assert.deepEqual(lookups, [studio.url + '?date=2099-01-02']);
    assert.equal(clicks.length + submissions.length, 0);
    const [slot] = slots;
    const book = () => bookConciergeSlot(studio, slot, contact, claim);
    for (pageHTML of [
      html.replace('No fees.', 'No fees.<span hidden>A deposit is required.</span>'),
      html.replace('No fees.', 'No fees.<details><summary>More</summary>No-show fee applies.</details>'),
      html.replace('No fees.', 'No fees.<div style="display:none">No-show charge.</div>'),
      html.replace('No fees.', 'No fees. This is a takeaway order.'),
      html.replace('No fees.', 'No fees. 2 movie tickets added to cart.'),
      html.replace('No fees.', 'No fees. Total 45 EUR.'),
      html.replace('No fees.', 'No fees. $25-50.'),
      html.replace('No fees.', 'No fees. -$25.'),
      html.replace('No fees.', 'No fees. US$25.'),
      html.replace('No fees.', 'No fees. Free class.'),
      html.replace('45 minutes', '45 minutes at 8:00pm'),
      html.replace('45 minutes', '2 hours'),
      html.replace('January 2, 2099', 'January 2, 2099, moved to January 3, 2099'),
      html.replace('value="15:00"', 'value="4pm"'),
      html.replace('value="15:00"', 'value="15:00" label="5pm"'),
      html.replace('<option value="15:00">', '<optgroup label="Extra deposit"><option value="15:00">'),
      html.replace('name="full_name"', 'name="full_name" readonly'),
      html.replace('No fees.', 'No fees. <input type="image" value="Other">'),
      html.replace('No deposit. No fees.', 'No deposit. Cancellation fee of $10.'),
      html.replace('No fees', 'No fees. Payment due now'),
      html.replace('3:00 pm · CAD $25', '3:00 pm · CAD $25 plus fees'),
      html.replace('3:00 pm · CAD $25', '3:00 pm · USD $25'),
      html.replace('3:00 pm · CAD $25', '3:00 pm · CAD $25 per guest'),
      html.replace('4pm', '3pm'),
    ])
      await assert.rejects(findConciergeSlots(studio, range), pageHTML);
    for (pageHTML of [
      html.replace('$25', '$35'),
      html.replace('3:00 pm', '3:10 pm'),
      html.replace('No deposit', 'Deposit required'),
      html.replace('No fees', 'No fees unless late'),
      html.replace('No fees', 'No fees. Subscribe to promotional texts.'),
      html.replace('No fees', 'No fees. Sales tax extra'),
      html.replace('Lee', 'Alex'),
      html.replace('Yoga', 'Massage'),
      html.replace('Coquitlam', 'Burnaby'),
      html.replace('/book', 'https://other.example.com/book'),
      html.replace('</form>', '<button>Confirm appointment</button></form>'),
      html.replace('</form>', '<input name="credit_card"></form>'),
      html.replace('</form>', '<input name="offer" type="checkbox"></form>'),
      html.replace('CAD $25', 'USD $25'),
      html.replace('CAD $25', 'CAD $25.99 per person'),
      html.replace('CAD $25', 'from CAD $25'),
      html.replace('CAD $25', 'CAD $25 - $50'),
      html.replace('15:00', '16:00'),
    ]) {
      const result = await book();
      assert.match(result.status, /^(failed|unavailable)$/);
    }
    assert.equal(claims + clicks.length + submissions.length, 0);
    pageHTML = html;
    const revoke = async () => {
      delete process.env.HUGO_CONCIERGE_VENUES;
      return true;
    };
    assert.deepEqual(await bookConciergeSlot(studio, slot, contact, revoke), { status: 'failed' });
    process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([studio, cafe]);
    const pause = async () => {
      process.env.HUGO_CONCIERGE = '0';
      return true;
    };
    assert.deepEqual(await bookConciergeSlot(studio, slot, contact, pause), { status: 'failed' });
    process.env.HUGO_CONCIERGE = '1';
    assert.deepEqual(await bookConciergeSlot(studio, slot, contact, async () => false), { status: 'failed' });
    assert.equal(submissions.length, 0);
    assert.deepEqual(await book(), { status: 'confirmed', reference: 'STU-19' });
    assert.equal(claims, 1);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].endpoint, studio.submitUrl);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(submissions[0].body)), {
      date: '2099-01-02',
      appointment_time: '15:00',
      full_name: contact.name,
      mobile: contact.phone,
    });
    for (confirmation of [
      receipt + '<p>Guest: Someone Else</p>',
      receipt + '<p>Verification required by email</p>',
      receipt + '<p>Demo only</p>',
      receipt.replace('Booking confirmed', 'Booking confirmed?'),
      receipt.replace('Booking confirmed', 'Booking confirmed only after staff approval'),
      receipt.replace('Booking confirmed', '<dialog>Booking confirmed</dialog>'),
      receipt.replace('Booking confirmed', 'Booking confirmed subject to availability'),
      receipt.replace('Booking confirmed', 'Booking confirmed. Awaiting approval.'),
      receipt + '<p>Balance $25 EUR</p>',
      receipt + '<p>New appointment January 3, 2099</p>',
      receipt + '<p>Moved to noon</p>',
      receipt.replace('STU-19', 'TBD'),
      receipt.replace('3pm', '4pm'),
      receipt.replace('$25', '$26'),
      receipt.replace('Booking confirmed', 'Booking not confirmed'),
      receipt + '<span>Confirmation #OTHER</span>',
      receipt.replace('Lee', 'Alex'),
      '<h1>Thank you!</h1>',
    ]) {
      const count: number = submissions.length;
      assert.deepEqual(await book(), { status: 'uncertain' }, confirmation);
      assert.equal(submissions.length, count + 1);
    }
    dropped = true;
    const beforeFailure: number = submissions.length;
    assert.deepEqual(await book(), { status: 'uncertain' });
    assert.equal(submissions.length, beforeFailure + 1);
    dropped = false;
    const partySelect = (label: string) =>
      restaurant.replace(
        '<input type="hidden" name="party_size" value="2">',
        '<select name="party_size"><option value="2" selected>' + label + '</option></select>',
      );
    for (pageHTML of [partySelect('3 guests'), partySelect('2 guests, $5 deposit')])
      await assert.rejects(findConciergeSlots(cafe, range, 2));
    pageHTML = partySelect('2 guests');
    assert.deepEqual(
      (await findConciergeSlots(cafe, range, 2)).map((s) => s.start),
      [start],
    );
    pageHTML = restaurant;
    const [table] = await findConciergeSlots(cafe, range, 2);
    assert.equal(table.priceCents, 0);
    assert.equal(lookups.at(-1), cafe.url + '?date=2099-01-02&party_size=2');
    const before = submissions.length;
    assert.deepEqual(await bookConciergeSlot(cafe, table, contact, claim, 3), { status: 'failed' });
    assert.equal(submissions.length, before);
    confirmation =
      '<h1>Reservation confirmed</h1><p>Sample Bistro, Coquitlam. Party of 2. 2099-01-02 3pm. $0 CAD. Reference: DIN-20</p>';
    assert.deepEqual(await bookConciergeSlot(cafe, table, contact, claim, 2), {
      status: 'confirmed',
      reference: 'DIN-20',
    });
    assert.equal(new URLSearchParams(submissions.at(-1)!.body).get('slot_id'), 'ref3');
    confirmation = confirmation.replace('Party of 2', 'Party of 3');
    assert.deepEqual(await bookConciergeSlot(cafe, table, contact, claim, 2), { status: 'uncertain' });
    await t.test(
      'rediscover the form before checkout and bind the exact page, date and approved action',
      async () => {
        process.env.HUGO_WEB_AGENT = '1';
        const home = studioHome;
        process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([home]);
        const menu = home.url + 'appointments',
          listing = home.url + 'availability',
          selected = listing + '?date=2099-01-02';
        pageHTML = html.replace('<script src="/app.js"></script>', '');
        confirmation = receipt;
        pages.set(home.url, '<h1>Sample Studio</h1><a href="/appointments">Book now</a>');
        pages.set(menu, '<a href="/availability">View availability</a>');
        pages.set(listing, pageHTML.replace('$25', '$30'));
        pages.set(selected, pageHTML);
        const path = [home.url, menu, listing, selected];
        const mark = lookups.length;
        const [chosen] = await findConciergeSlots(home, range);
        assert.deepEqual(lookups.slice(mark), path);
        assert.equal(chosen.priceCents, 2500, 'only the date-specific document can supply the price');
        assert.notEqual(chosen.id, slot.id);
        const initial = [claims, submissions.length, clicks.length];
        const checkout = () => bookConciergeSlot(home, chosen, contact, claim);
        pages.set(menu, '<a href="/new-availability">View availability</a>');
        pages.set(home.url + 'new-availability', pageHTML);
        pages.set(home.url + 'new-availability?date=2099-01-02', pageHTML);
        assert.deepEqual(
          await checkout(),
          { status: 'unavailable' },
          'identical fields on a changed page require a new quote',
        );
        assert.equal(lookups.at(-1), home.url + 'new-availability?date=2099-01-02');
        pages.set(menu, '<a href="https://other.example.com/availability">View availability</a>');
        assert.deepEqual(await checkout(), { status: 'failed' });
        assert(!lookups.some((s) => s.startsWith('https://other.')));
        pages.set(menu, '<a href="/availability">View availability</a>');
        for (const page of [
          pageHTML.replace('/book', '/different-action'),
          pageHTML.replace('type="submit"', 'formaction="/book-other" type="submit"'),
          '<form method="post" action="/book"><input name="email"><button>Subscribe</button></form>',
          pageHTML.replace('</form>', '<input type="password"></form>'),
          pageHTML + '<form method="post" action="/other"></form>',
        ]) {
          pages.set(listing, page);
          assert.deepEqual(await checkout(), { status: 'failed' });
          assert.equal(lookups.at(-1), listing, 'do not disclose dates until a matching form is found');
        }
        pages.set(listing, pageHTML);
        pages.set(selected, pageHTML.replace('/book', '/different-action'));
        assert.deepEqual(await checkout(), { status: 'failed' });
        assert.deepEqual([claims, submissions.length, clicks.length], initial);
        pages.set(selected, pageHTML);
        const before = lookups.length;
        assert.deepEqual(await checkout(), { status: 'confirmed', reference: 'STU-19' });
        assert.deepEqual(lookups.slice(before), path);
        assert.deepEqual(
          [claims, submissions.length, clicks.length],
          initial.map((n) => n + 1),
        );
        assert.equal(submissions.at(-1)?.endpoint, home.submitUrl);
        assert.equal(submissions.at(-1)?.body, submissions[0].body);
        pages.clear();
      },
    );
    await t.test('a reviewed guest site can publish its own POST endpoint, bound to each quote', async () => {
      process.env.HUGO_WEB_AGENT = '1';
      const home = guestStudio;
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([home]);
      const listing = home.url + 'appointments';
      const filtered = listing + '?date=2099-01-02';
      const published = home.url + 'guest/appointments/create';
      const initial = [claims, submissions.length, clicks.length];
      pageHTML = html
        .replace('<script src="/app.js"></script>', '')
        .replace('/book', '/guest/appointments/create');
      pages.set(home.url, '<a href="/appointments">Book now</a>');
      pages.set(listing, pageHTML);
      pages.set(filtered, pageHTML.replace('/guest/appointments/create', published));
      confirmation = receipt;
      const [quote] = await findConciergeSlots(home, range);
      assert.equal(quote.priceCents, 2500);
      assert.deepEqual(lookups.slice(-3), [home.url, listing, filtered]);
      assert.deepEqual([claims, submissions.length, clicks.length], initial);
      const checkout = () => bookConciergeSlot(home, quote, contact, claim);
      for (const destination of [
        '//other.samplefixtures.ca/book',
        'https://studio.samplefixtures.ca.other.ca/book',
        'https://other@studio.samplefixtures.ca/book',
        'http://studio.samplefixtures.ca/book',
        '/booking/../book',
        '/admin/appointments/create',
        '/api/payment/book',
        '/cancel',
        '/guest/appointments/delete',
        '/booking/42',
        '/send',
        '/submit',
        '/book?redirect=elsewhere',
        '/book#fragment',
        '/b%6fok',
        '/book\\appointments',
        'javascript:submit()',
      ]) {
        pages.set(listing, pageHTML.replace('/guest/appointments/create', destination));
        assert.deepEqual(await checkout(), { status: 'failed' }, destination);
        assert.equal(lookups.at(-1), listing, 'untrusted action must not receive a date');
      }
      for (const page of [
        pageHTML.replace('method="POST"', 'method="GET"'),
        pageHTML.replace('method="POST"', 'method="POST" action="/book"'),
        pageHTML.replace('type="submit"', 'formaction="/book" type="submit"'),
        pageHTML.replace('type="submit"', 'onclick="send()" type="submit"'),
        pageHTML.replace('type="tel"', 'type="password"'),
        pageHTML + '<form method="post" action="/book"></form>',
      ]) {
        pages.set(listing, page);
        assert.deepEqual(await checkout(), { status: 'failed' });
        assert.equal(lookups.at(-1), listing);
      }
      const changed = pageHTML.replace('/guest/appointments/create', '/book');
      pages.set(listing, pageHTML);
      pages.set(filtered, changed);
      assert.deepEqual(
        await checkout(),
        { status: 'failed' },
        'the filtered form disagrees with the entry page',
      );
      pages.set(listing, changed);
      assert.deepEqual(
        await checkout(),
        { status: 'unavailable' },
        'a different valid action requires a fresh quote',
      );
      pages.set(listing, pageHTML);
      pages.set(filtered, pageHTML.replace('$25', '$30'));
      assert.deepEqual(await checkout(), { status: 'unavailable' });
      pages.set(filtered, pageHTML.replace('No fees.', 'A deposit is required.'));
      assert.deepEqual(await checkout(), { status: 'failed' });
      for (const mismatch of ['Location: Burnaby', 'Service: Massage', 'Instructor: Taylor']) {
        pages.set(filtered, pageHTML.replace('No fees.', 'No fees. ' + mismatch));
        await assert.rejects(findConciergeSlots(home, range), /Unverified booking page/);
      }
      assert.deepEqual([claims, submissions.length, clicks.length], initial);
      pages.set(filtered, pageHTML);
      assert.deepEqual(await bookConciergeSlot(home, quote, contact, async () => false), {
        status: 'failed',
      });
      assert.deepEqual(
        await bookConciergeSlot(home, quote, contact, async () => {
          process.env.HUGO_WEB_AGENT = '0';
          return true;
        }),
        { status: 'failed' },
      );
      process.env.HUGO_WEB_AGENT = '1';
      assert.equal(submissions.length, initial[1]);
      assert.deepEqual(await checkout(), { status: 'confirmed', reference: 'STU-19' });
      assert.equal(submissions.at(-1)?.endpoint, published);
      assert.equal(submissions.at(-1)?.body, submissions[0].body);
      confirmation = receipt.replace('3pm', '4pm');
      assert.deepEqual(await checkout(), { status: 'uncertain' });
      assert.equal(submissions.length, initial[1] + 2);
      pages.clear();
    });
    await t.test('a grid of native submitters rehearses only the quoted time and exact price', async () => {
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([studio]);
      pageHTML = grid;
      const before = [claims, submissions.length, clicks.length];
      const available = await findConciergeSlots(studio, range);
      assert.deepEqual(
        available.map((s) => [s.start, s.priceCents]),
        [
          [start, 2500],
          ['2099-01-02T23:00:00.000Z', 3050],
        ],
      );
      const checkout = () => bookConciergeSlot(studio, available[1], contact, claim);
      for (pageHTML of [
        grid.replace('16:00:00-07', '15:00:00-07'),
        grid.replace('value="16:00"', 'value="15:00"'),
        grid.replace('value="16:00"', 'value="17:00"'),
        grid.replace('value="16:00"', 'value="16:00" aria-label="Book at 7pm"'),
        grid.replace('value="16:00"', 'value="16:00" formaction="/other"'),
        grid.replace('name="appointment_time"', 'name="slot"'),
        grid.replace('Book 3pm', 'Cancel 3pm'),
        grid.replace('Book 3pm', 'Reserve 3pm'),
        grid.replace('Book 3:30 pm', 'Book 3:30 pm plus fees'),
        grid.replace('CAD $30.50', 'CAD $30.50 plus tax'),
        grid.replace('CAD $30.50', 'USD $30.50'),
        grid.replace('No deposit', 'Deposit required'),
        grid.replace('Choose a time', 'Location: Richmond'),
        grid.replace('Choose a time', 'Service: Meditation'),
        grid.replace('Choose a time', 'Instructor: Taylor'),
        grid.replace('</fieldset>', '<button>Book</button></fieldset>'),
        grid.replace('</fieldset>', '<input type="radio" name="slot" value="other"></fieldset>'),
        grid.replace('<span>', '<span hidden>'),
      ])
        await assert.rejects(findConciergeSlots(studio, range), pageHTML);
      for (pageHTML of [
        grid.replace('$30.50', '$35'),
        grid.replaceAll('Book ', 'Reserve '),
        grid.replace('value="16:00"', 'value="16:00" disabled'),
        grid.replace('name="mobile"', 'name="phone"'),
        html,
      ])
        assert.deepEqual(await checkout(), { status: 'unavailable' });
      assert.deepEqual([claims, submissions.length, clicks.length], before);
      pageHTML = grid;
      assert.deepEqual(await bookConciergeSlot(studio, available[1], contact, async () => false), {
        status: 'failed',
      });
      assert.equal(submissions.length, before[1]);
      confirmation = receipt.replace('3pm', '4pm').replace('$25.00', '$30.50');
      assert.deepEqual(await checkout(), { status: 'confirmed', reference: 'STU-19' });
      assert.equal(claims, before[0] + 1);
      assert.equal(submissions.length, before[1] + 1);
      assert.equal(submissions.at(-1)?.endpoint, studio.submitUrl);
      assert.equal(
        submissions.at(-1)?.body,
        'date=2099-01-02&full_name=Casey+Vale&mobile=%2B16045550123&appointment_time=16%3A00',
      );
      assert.equal(
        clicks.at(-1),
        'date=2099-01-02&full_name=Test+Guest&mobile=%2B16045550100&appointment_time=16%3A00',
      );
      confirmation = receipt;
      assert.deepEqual(
        await checkout(),
        { status: 'uncertain' },
        'a receipt for the first button is not a booking at the second time',
      );
    });
    await t.test('a reviewed guest page with only slot buttons can publish its booking URL', async () => {
      process.env.HUGO_WEB_AGENT = '1';
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([guestStudio]);
      const listing = guestStudio.url + 'appointments';
      const filtered = listing + '?date=2099-01-02';
      const published = grid.replace('/book', '/guest/appointments/create');
      pageHTML = published;
      pages.set(guestStudio.url, '<a href="/appointments">Book now</a>');
      pages.set(listing, published);
      pages.set(filtered, published);
      const [quote] = await findConciergeSlots(guestStudio, range);
      assert.equal(quote.priceCents, 2500);
      assert.deepEqual(lookups.slice(-3), [guestStudio.url, listing, filtered]);
      const checkout = () => bookConciergeSlot(guestStudio, quote, contact, claim);
      const before = submissions.length;
      pages.set(filtered, published.replace('/guest/appointments/create', '/book'));
      assert.deepEqual(await checkout(), { status: 'failed' });
      assert.equal(submissions.length, before);
      // A different slot sold out. The chosen offer and terms remain unchanged.
      pages.set(filtered, published.replace('value="16:00"', 'value="16:00" disabled'));
      confirmation = receipt;
      assert.deepEqual(await checkout(), { status: 'confirmed', reference: 'STU-19' });
      assert.equal(submissions.length, before + 1);
      assert.equal(submissions.at(-1)?.endpoint, guestStudio.url + 'guest/appointments/create');
      assert.equal(new URLSearchParams(submissions.at(-1)?.body).get('appointment_time'), '15:00');
      pages.clear();
    });
    await t.test('only the final verified restaurant page receives the date and party filters', async () => {
      process.env.HUGO_WEB_AGENT = '1';
      const home = cafeHome;
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([home]);
      const listing = home.url + 'availability',
        selected = listing + '?date=2099-01-02&party_size=2';
      pageHTML = restaurant;
      confirmation =
        '<h1>Reservation confirmed</h1><p>Sample Bistro, Coquitlam. Party of 2. 2099-01-02 3pm. $0 CAD. Reference: DIN-20</p>';
      pages.set(home.url, '<a href="/availability">View availability</a>');
      pages.set(listing, restaurant);
      pages.set(selected, restaurant);
      const before = lookups.length;
      const [chosen] = await findConciergeSlots(home, range, 2);
      assert.deepEqual(await bookConciergeSlot(home, chosen, contact, claim, 2), {
        status: 'confirmed',
        reference: 'DIN-20',
      });
      const path = [home.url, listing, selected];
      assert.deepEqual(lookups.slice(before), [...path, ...path]);
      assert.equal(submissions.at(-1)?.endpoint, home.submitUrl);
      assert.equal(new URLSearchParams(submissions.at(-1)?.body).get('party_size'), '2');
      pages.clear();
      process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([studio, cafe]);
    });
    await t.test(
      'guest offers share one trusted public GET, never the dated inventory or checkout',
      async () => {
        process.env.HUGO_WEB_AGENT = '1';
        process.env.HUGO_LINK_CHECKOUT = '1';
        const { GET } = await import('../src/app/guest/[shop]/[step]/route');
        const { startLinked } = await import('../src/server/linked-checkout');
        const home = studioHome.url + 'guest/cedar/services';
        const listing = studioHome.url + 'guest/cedar/slots';
        const filtered = listing + '?date=2099-01-02';
        for (const url of [home, listing, filtered]) {
          const step = url === home ? 'services' : 'slots';
          const response = await GET(new Request(url), { params: Promise.resolve({ shop: 'cedar', step }) });
          pages.set(
            url,
            (await response.text()).replaceAll('hugo-instagram.vercel.app', 'studio.samplefixtures.ca'),
          );
        }
        pageHTML = pages.get(home)!;
        const first = guestReader(home);
        const before = lookups.length;
        const result = await startLinked(
          'book a haircut tomorrow at 3pm ' + home,
          '2099-01-01T17:00:00Z',
          'America/Vancouver',
          first,
        );
        const target = result?.draft?.target;
        assert(target?.kind === 'guest' && target.offer, JSON.stringify(result));
        assert.deepEqual(lookups.slice(before), [home, listing, filtered]);
        const { venue, offer } = target;
        const submitted = submissions.length;
        // A saved draft, an already-consumed reader and an injected reader
        // cannot replay a declaration after the merchant revokes it.
        pages.set(home, '<h1>No guest checkout</h1>');
        await assert.rejects(findConciergeSlots(venue, range, undefined, true, first));
        const injected = guestReader(home, async () => pageHTML);
        await injected(new URL(home));
        await assert.rejects(findConciergeSlots(venue, range, undefined, true, injected));
        assert.deepEqual(await bookConciergeSlot(venue, offer, contact, claim, undefined, true), {
          status: 'failed',
        });
        assert.deepEqual(lookups.slice(before + 3), [home, home, home]);
        assert.equal(submissions.length, submitted);
        pages.clear();
      },
    );
    assert.doesNotMatch(clicks.join(' '), /Casey|6045550123/);
    assert.match(clicks[0], /Test\+Guest/);
    pageHTML = html;
    privateAddress = true;
    await assert.rejects(findConciergeSlots(studio, range));
    assert.equal(sessions, releases);
  },
);
