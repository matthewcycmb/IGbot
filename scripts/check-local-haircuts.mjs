// Manual acceptance run. Only the optional remote browser may reach a
// network. Every fixture destination, profile, claim and calendar is isolated.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import { Readable, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { mock } from 'node:test';
import { chromium } from 'playwright';
import { localBookingPlaces } from '../src/server/local-booking-places.ts';
import { salonStep, finishSalonBooking } from '../src/server/salon-flow.ts';
import { bookingRoute } from '../src/server/booking-dispatch.ts';
import { mac } from '../src/server/config.ts';
import { salonCalendarOwner } from '../src/server/salon-calendar.ts';
import { Temporal } from '@js-temporal/polyfill';

import { localZone } from '../src/zone.ts';
import { haircutRequest } from '../src/server/salon-language.ts';
const nearby = process.argv.includes('--nearby');
const cloud = process.argv.includes('--cloud');
const conversations = process.argv.includes('--conversations');
assert(!(cloud && conversations), 'Serial QA runs with local, isolated Chromium only');
const api = 'https://api.browserbase.com/v1/sessions';
const launch = cloud ? process.env.BROWSERBASE_API_KEY : 'offline-probe-not-a-key';
const project = cloud ? process.env.BROWSERBASE_PROJECT_ID : randomUUID();
assert(launch && project);
const transport = globalThis.fetch;
const zone = 'America/Vancouver';
const day = Temporal.Now.zonedDateTimeISO(localZone(zone, new Date().toISOString()))
  .toPlainDate()
  .add({ days: 1 })
  .toString();
const selected = [
  '100stars',
  'ramis-cut-coquitlam',
  'alibaba-fade',
  'seol-hair',
  'prestigious',
  'gentlemen-box',
  'vancut',
  'nextcut',
  'juniors',
  'jj-barbershop',
  'mr-mustache',
  'blurred',
  'diplex',
  'gold-star-fade',
  'mitm',
];
const all = [
  { id: '100stars', name: '100 Stars', area: 'Coquitlam', priceCents: 2500 },
  ...localBookingPlaces,
];
const businesses = selected.map((id) => all.find((x) => x.id === id));
assert.equal(new Set(businesses.map((p) => p.name)).size, 15);
const currentEnv = process.env;
process.env = {
  PATH: currentEnv.PATH,
  HOME: currentEnv.HOME,
  TMPDIR: currentEnv.TMPDIR,
  NODE_ENV: 'test',
  APPROVED_SCOPE: 'bot',
  APP_SECRET: randomBytes(32).toString('hex'),
  HUGO_CLOUD: '1',
  HUGO_WEB_AGENT: '1',
  HUGO_WEB_ENABLED: '1',
  HUGO_CONCIERGE: '1',
  BROWSERBASE_PROJECT_ID: project,
  BROWSERBASE_API_KEY: launch,
  HUGO_SALON_COMPOSIO_API_KEY: 'simulated',
  HUGO_SALON_GOOGLECALENDAR_AUTH_CONFIG_ID: 'ac_sandbox',
};
const local = cloud
  ? null
  : await chromium.launch({
      channel: process.platform === 'darwin' ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
const origin = 'https://book.hugoofflinefixtures.ca';
const claims = new Set(),
  events = new Map();
const client = Object.assign(new EventEmitter(), {
  release() {},
  async query(sql, args) {
    if (sql.includes('INSERT INTO bot_booking_attempts')) {
      if (claims.has(args[3])) return { rowCount: 0 };
      claims.add(args[3]);
      return { rowCount: 1 };
    }
    if (sql.includes('bot_enforcement')) return { rowCount: 0 };
    if (/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory)/.test(sql) || sql.includes('bot_web_budget'))
      return { rowCount: 1 };
    throw Error('Unrecognized fixture query');
  },
});
globalThis.igbotControl = { connect: async () => client, query: client.query };
let scenario,
  launchAfter = 0;
const syntheticId = randomUUID();
mock.method(Resolver.prototype, 'resolve4', async (host) => {
  assert.equal(host, new URL(origin).hostname);
  return ['93.184.216.34'];
});
const realRequest = https.request.bind(https);
mock.method(https, 'request', (...args) => {
  const [url, options, respond] = args;
  if (cloud && /^connect(?:\.[a-z0-9-]+)?\.browserbase\.com$/.test(url.hostname ?? url.host))
    return realRequest(...args);
  assert.equal(url.origin, origin);
  let raw = '';
  return new Writable({
    write(chunk, _, cb) {
      raw += chunk.toString();
      cb();
    },
    final(cb) {
      const s = scenario;
      let result;
      if (options.method === 'POST') {
        const body = new URLSearchParams(raw);
        assert.equal(url.pathname, s.action);
        assert.equal(body.get('full_name'), s.contact.name);
        assert.equal(body.get('mobile'), s.contact.phone);
        assert.equal(body.get('date'), day);
        if (s.party) assert.equal(body.get('party_size'), String(s.party));
        assert.equal(s.approved ?? true, true);
        assert.equal(body.get(s.field), s.value);
        assert(options.headers['Idempotency-Key']);
        assert.equal(s.writes++, 0);
        result = s.receipt;
      } else {
        assert.equal(options.method, 'GET');
        if (url.pathname === s.root) result = s.home;
        else if (url.pathname === s.menu) result = s.services;
        else {
          assert.equal(url.pathname, s.landing);
          if (url.search) {
            assert.equal(url.searchParams.get('date'), day);
            if (s.party) assert.equal(url.searchParams.get('party_size'), String(s.party));
            s.dates++;
          }
          result = s.dates > 1 && s.approved && s.changed ? s.changed : s.html;
        }
      }
      respond(
        Object.assign(Readable.from([Buffer.from(result)]), {
          statusCode: 200,
          headers: { 'content-type': 'text/html' },
        }),
      );
      cb();
    },
  });
});
if (local)
  mock.method(chromium, 'connectOverCDP', async () => {
    let page;
    return {
      newPage: async (options) => {
        assert(options.offline && !options.javaScriptEnabled);
        page = await local.newPage(options);
        return page;
      },
      close: async () => page?.context().close(),
    };
  });
mock.method(globalThis, 'fetch', async (raw, init = {}) => {
  const url = new URL(raw),
    s = scenario;
  if (url.origin === 'https://api.browserbase.com') {
    const create = url.href === api;
    assert(create || /^\/v1\/sessions\/[\da-f-]{36}$/.test(url.pathname));
    if (create) {
      assert.deepEqual(JSON.parse(init.body).browserSettings.allowedDomains, [new URL(origin).hostname]);
      if (cloud) launchAfter = Date.now() + 13000;
      s.sessions++;
    } else s.releases++;
    if (cloud) return transport(raw, init);
    return Response.json(
      create
        ? {
            id: syntheticId,
            projectId: project,
            region: 'us-west-2',
            status: 'RUNNING',
            keepAlive: false,
            connectUrl: 'wss://connect.usw2.browserbase.com/?signingKey=synthetic',
          }
        : {},
    );
  }
  assert.equal(url.origin, 'https://backend.composio.dev');
  if (url.pathname === '/api/v3/connected_accounts') {
    assert.equal(url.searchParams.get('user_ids'), salonCalendarOwner(s.actor));
    return Response.json({
      items: [
        {
          id: 'ca_sandbox',
          user_id: salonCalendarOwner(s.actor),
          toolkit: { slug: 'googlecalendar' },
          auth_config: { id: 'ac_sandbox', auth_scheme: 'OAUTH2', is_disabled: false },
          status: 'ACTIVE',
          is_disabled: false,
          experimental: { account_type: 'PRIVATE' },
        },
      ],
    });
  }
  assert.equal(url.pathname, '/api/v3/tools/execute/proxy');
  const { endpoint, body, method } = JSON.parse(init.body);
  assert.equal(endpoint, 'https://www.googleapis.com/calendar/v3/calendars/primary/events');
  assert.equal(method, 'POST');
  assert.equal(s.writes, 1);
  assert.equal(body.visibility, 'private');
  const service = s.venue.service;
  assert.equal(body.summary, service[0].toUpperCase() + service.slice(1) + ' at ' + s.venue.name);
  assert(!['uncertain', 'wrong receipt', 'pending'].includes(s.outcome));
  assert.equal(body.start.dateTime, s.start);
  assert(!events.has(body.id));
  assert.equal(Date.parse(body.end.dateTime) - Date.parse(s.start), s.venue.durationMinutes * 60000);
  const event = { ...body, kind: 'calendar#event', status: 'confirmed' };
  events.set(body.id, event);
  return Response.json({ status: 201, data: event });
});
const escape = (s) => s.replaceAll('&', '&amp;');
function build(p, i) {
  const root = '/branch/' + (i + 1);
  const menu = root + '/services',
    landing = root + '/availability';
  const action = ['/book', '/appointments', '/online/reservations/submit'][i % 3];
  const staff = ['Alex', 'Lee', 'Taylor', 'Morgan', 'Sam'][i % 5];
  const name = p.name.replace(/[^\p{L}\d &.'’\-]/gu, ' ').trim();
  const venue = {
    name,
    staff,
    service: 'haircut',
    area: p.area,
    id: p.id,
    url: origin + root,
    navigate: true,
    discoverSubmit: true,
    durationMinutes: 30 + (i % 3) * 15,
    currency: 'CAD',
    timeZone: zone,
  };
  const time = i === 0 ? '15:00' : 13 + (i % 4) + ':' + ['00', '15', '30', '45'][Math.floor(i / 4)];
  const [hour, min] = time.split(':');
  const start = new Date(
    Temporal.ZonedDateTime.from(day + 'T' + time + '[' + localZone(zone, day) + ']').epochMilliseconds,
  ).toISOString();
  const display = Number(hour) - 12 + ':' + min + 'pm';
  const price = (p.priceCents ?? 2200 + i * 100) / 100;
  const field = ['appointment_time', 'slot', 'time'][i % 3];
  const value = time;
  const identity = escape(name) + ', ' + p.area + ' · Haircut with ' + staff;
  const quote = display + ' · CAD $' + price;
  const control =
    i % 2 === 0
      ? '<label>Choose a time<select name="' +
        field +
        '" required><option disabled value="">Select</option><option value="' +
        time +
        '">' +
        quote +
        '</option></select></label>'
      : '<label><input type="radio" name="' + field + '" value="' + value + '">' + quote + '</label>';
  const inputs = [
    '<label>Full name<input required name="full_name"></label>',
    '<label>Phone <input name="mobile" type="tel" required></label>',
  ];
  const html =
    '<!doctype html><main><h1>' +
    identity +
    '</h1><p>' +
    day +
    ' · ' +
    venue.durationMinutes +
    ' minutes</p><p>Pay at the studio. No deposit. No fees.</p><form method="post" action="' +
    action +
    '"><input type="hidden" name="date" value="' +
    day +
    '">' +
    control +
    (i % 3 ? inputs : inputs.reverse()).join('') +
    '<button type="submit">Confirm appointment</button></form></main>';
  const code = 'CUT-' + (1000 + i);
  const receipt =
    '<h2>Booking confirmed</h2><p>' +
    identity +
    ' · ' +
    day +
    ' at ' +
    display +
    ' · CAD $' +
    price +
    '</p><p>Confirmation #' +
    code +
    '</p>';
  const home =
    '<a href="/about">About</a><a href="' +
    (i % 3 ? menu : landing) +
    '">' +
    ['View availability', 'Book now', 'Schedule an appointment'][i % 3] +
    '</a>';
  const services = '<a href="' + landing + '">View available times</a>';
  return {
    root,
    menu,
    landing,
    venue,
    field,
    value,
    start,
    html,
    action,
    home,
    services,
    receipt,
    code,
    contact: { name: 'Hugo Tester', phone: '+160455501' + String(i + 10) },
    actor: mac('reservation-actor', 'tester' + i),
    sessions: 0,
    releases: 0,
    writes: 0,
    dates: 0,
  };
}
let completed = 0;
try {
  if (conversations) {
    const { runInBrowser } = await import('./action-browser.mjs');
    await runInBrowser({
      day,
      zone,
      origin,
      events,
      use: (s) => {
        scenario = s;
      },
    });
  } else
    for (const [i, p] of businesses.entries()) {
      const s = (scenario = build(p, i));
      const t = Date.now();
      const step = { name: 'routing' };
      try {
        process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([s.venue]);
        const text = 'hugo book me a haircut tomorrow afternoon' + (nearby ? '' : ' at ' + s.venue.name);
        const route = bookingRoute(text);
        if (nearby) assert(haircutRequest(text) && !route?.plan);
        else assert.equal(route?.method, 'browser');
        const thread = { id: 'meta:' + s.actor, is_group: false };
        const m = { id: 'request', senderId: 'test' + i, text, at: new Date().toISOString() };
        const setup = { name: true, phone: true, revision: 'sandbox', area: p.area, calendar: true };
        const request = salonStep(
          thread,
          m,
          text,
          [],
          s.actor,
          zone,
          undefined,
          undefined,
          setup,
          route?.plan,
        );
        step.name = 'search';
        assert('search' in request);
        if (cloud) await wait(Math.max(0, launchAfter - Date.now()));
        const answer = await request.search();
        step.name = 'quote';
        assert(answer.draft?.offer);
        assert.equal(answer.draft.offer.slot.start, s.start);
        assert(answer.text.includes(s.venue.name));
        assert.match(answer.text, /works for u/i);
        assert.equal(s.writes, 0);
        assert.equal(events.size, completed);
        const prompt = {
          senderId: 'owner',
          id: 'offer',
          at: new Date().toISOString(),
          text: answer.text,
          privateForm: true,
        };
        const response = nearby ? 'yea' : ['yea', 'yes', 'sounds good', 'go ahead', 'yep'][i % 5];
        const yes = { ...m, id: 'yes', text: response, at: new Date().toISOString() };
        step.name = 'approval';
        const approval = salonStep(
          thread,
          yes,
          response,
          [m, prompt],
          s.actor,
          zone,
          answer.draft,
          undefined,
          setup,
        );
        assert.equal(approval.draft?.delivery?.prompt.id, prompt.id);
        assert(approval.draft.saved.name && approval.draft.saved.phone);
        approval.draft.contact = s.contact;
        step.name = 'booking';
        if (cloud) await wait(Math.max(0, launchAfter - Date.now()));
        const result = await finishSalonBooking(
          approval.draft,
          randomUUID(),
          s.actor,
          thread,
          async () => true,
        );
        assert.equal(s.writes, 1);
        assert.equal(s.dates, 2);
        assert.equal(s.sessions, 2);
        assert.equal(s.releases, 2);
        step.name = 'receipt';
        assert(result.includes(s.code));
        assert(result.includes(s.venue.name));
        step.name = 'calendar';
        assert.match(result, /added.*calendar/iu);
        assert.equal(events.size, completed + 1);
        completed++;
        console.log('HaircutPilot', p.id, 'ok', s.sessions, s.writes, 'verified calendar', Date.now() - t);
      } catch (e) {
        console.log('HaircutPilot', p.id, 'failed', step.name, e.name, s.sessions, s.writes, s.dates);
        if (!cloud && process.env.NODE_ENV === 'test')
          console.log(
            e.stack
              ?.split('\n')
              .filter((l) => l.includes('check-local-haircuts'))
              .slice(0, 2),
          );
        if (cloud) break;
      }
    }
} finally {
  mock.restoreAll();
  delete globalThis.igbotControl;
  process.env = currentEnv;
  await local?.close();
}
if (!conversations) {
  console.log(
    'HaircutPilot total',
    completed,
    'of',
    businesses.length,
    'calendars',
    events.size,
    cloud ? 'Browserbase' : 'local Chrome',
  );
  assert.equal(completed, businesses.length);
}
