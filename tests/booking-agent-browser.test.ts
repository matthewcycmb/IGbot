import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { GET, POST } from '../src/app/visit-lab/[step]/route';
import { agentPage, agentSite, visitLab } from '../src/server/agent-policy';
import { quoteAgent, bookAgent } from '../src/server/booking-agent';
import {
  startLinked,
  continueLinked,
  offerSavedDetails,
  type LinkedTools,
} from '../src/server/linked-checkout';
import { documentHtml } from '../src/server/public-document';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../src/zone';
import { appointmentInstant } from '../src/server/appointment-plan';

const url = visitLab + 'studio';
const site = agentSite(url, '', 'haircut')!;
const tomorrow = Temporal.Now.plainDateISO(localZone('America/Vancouver', new Date().toISOString()))
  .add({ days: 1 })
  .toString();
const window = {
  from: appointmentInstant(tomorrow, '14:00', 'America/Vancouver')!,
  until: appointmentInstant(tomorrow, '17:00', 'America/Vancouver')!,
};
const contact = { name: 'Hugo Tester', phone: '+12025550148' };
let browser: Browser;
before(async () => {
  process.env.HUGO_WEB_ENABLED = '1';
  process.env.HUGO_WEB_AGENT = '1';
  process.env.HUGO_CONCIERGE = '1';
  browser = await chromium.launch({
    channel: ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p))
      ? 'chrome'
      : undefined,
  });
});
after(async () => {
  await browser?.close();
});
function isolated() {
  const reads: string[] = [],
    writes: string[] = [];
  let tweak = (s: string) => s;
  const read: typeof documentHtml = async (u, p) => {
    const step = u.pathname.split('/').at(-1)!;
    const ctx = { params: Promise.resolve({ step }) };
    const res = p
      ? await POST(
          new Request(u, {
            method: 'POST',
            body: p.body,
            headers: {
              'Idempotency-Key': p.id,
              'Content-Type': 'application/x-www-form-urlencoded',
              'Content-Length': String(Buffer.byteLength(p.body)),
            },
          }),
          ctx,
        )
      : await GET(new Request(u), ctx);
    if (!res.ok) throw Error('Unexpected response ' + res.status);
    if (p) writes.push(p.body);
    else reads.push(step);
    return tweak(await res.text());
  };
  return {
    reads,
    writes,
    set: (fn: typeof tweak) => {
      tweak = fn;
    },
    tools: {
      read,
      asset: async () => {
        throw Error('Unexpected asset');
      },
      open: async () => ({
        browser,
        close: async () => {
          await Promise.all(browser.contexts().map((c) => c.close()));
        },
      }),
    },
  };
}

test('four independently loaded pages, fresh replay, exact payload, one receipt', async () => {
  const { tools, reads, writes } = isolated();
  const approved = await quoteAgent(site, window, undefined, undefined, tools);
  assert.deepEqual(reads, ['studio', 'services', 'times', 'details']);
  assert(approved);
  assert.equal(approved.slot.start, appointmentInstant(tomorrow, '15:00', 'America/Vancouver'));
  assert.deepEqual(approved.form.fields, ['name', 'phone']);
  assert.equal(writes.length, 0);
  let claims = 0;
  const result = await bookAgent(
    site,
    window,
    undefined,
    { approved, contact, id: randomUUID(), before: async () => ++claims === 1 },
    tools,
  );
  assert.equal(claims, 1);
  assert.equal(result.status, 'confirmed');
  if (result.status === 'confirmed') assert.match(result.reference, /^HX[A-Z0-9]+$/);
  assert.deepEqual(reads.slice(4), reads.slice(0, 4));
  assert.equal(Number(writes.length), 1);
});
test('revoke, changed price, wrong origin, stale offer and uncertain receipt never produce a false booking', async () => {
  const { tools, writes, set } = isolated();
  const approved = await quoteAgent(site, window, undefined, undefined, tools);
  assert(approved);
  let claims = 0;
  const submit = () =>
    bookAgent(
      site,
      window,
      undefined,
      { approved, contact, id: randomUUID(), before: async () => ++claims > 1 },
      tools,
    );
  assert.notEqual((await submit()).status, 'confirmed');
  for (const change of [
    (s: string) => s.replaceAll('$25', '$45').replaceAll('2500', '4500'),
    (s: string) => s.replace('/visit-lab/services', 'https://elsewhere.org/visit-lab/services'),
    (s: string) => s.replace('Haircut ·', 'Haircut · Deposit required ·'),
    (s: string) => s.replace('name="guest_phone"', 'name="other_phone"'),
  ]) {
    set(change);
    assert.notEqual((await submit()).status, 'confirmed');
  }
  assert.equal(claims, 1);
  assert.equal(writes.length, 0);
  set((s) => s.replace('Booking confirmed', 'Booking pending'));
  assert.equal((await submit()).status, 'uncertain');
  assert.equal(Number(writes.length), 1);
});
test('merchant discovery, profile review, changed preferences and no implicit release of a contact', async (t) => {
  const { tools, writes, set } = isolated();
  set((s) => s.replaceAll('Practice only', 'Cove Studio'));
  const merchant = {
    name: 'Cove Studio',
    area: 'Vancouver',
    url: 'https://cove-studio.ca/visit-lab/studio',
    prefix: '/visit-lab/',
    service: 'haircut',
    currency: 'CAD',
    timeZone: 'America/Vancouver',
    durationMinutes: 30,
  };
  const published = '<meta name="hugo-browser-booking" content=\'' + JSON.stringify(merchant) + "'>";
  assert(!agentSite(merchant.url, '', 'haircut'));
  assert(!agentSite(merchant.url, published + published, 'haircut'));
  assert.equal(agentSite(merchant.url, published, 'haircut')?.source, 'published');
  const prior = process.env.HUGO_AGENT_SITES;
  process.env.HUGO_AGENT_SITES = JSON.stringify([merchant]);
  t.after(() => {
    if (prior === undefined) delete process.env.HUGO_AGENT_SITES;
    else process.env.HUGO_AGENT_SITES = prior;
  });
  const now = new Date().toISOString();
  const api = {
    agent: {
      quote: ((...args) => quoteAgent(args[0], args[1], args[2], args[3], tools)) as typeof quoteAgent,
      book: bookAgent,
    },
  } as LinkedTools;
  const start = await startLinked(
    'hugo book me a haircut tomorrow at 3pm ' + merchant.url,
    now,
    merchant.timeZone,
    tools.read,
    api,
  );
  assert(start?.draft);
  assert.match(start.text, /name and phone number/);
  const saved = offerSavedDetails(start.draft, { revision: 'one', ...contact });
  assert(saved?.draft);
  assert.match(saved.text, /saved details/);
  assert(!saved.text.includes(contact.phone));
  assert.equal(saved.draft.expect, 'confirm');
  const edited = continueLinked(
    saved.draft,
    'change details',
    now,
    'id',
    { id: 'question', text: saved.text },
    api,
  );
  assert(!('search' in edited) && edited.draft);
  assert.deepEqual(edited.draft.values, {});
  assert(!offerSavedDetails(edited.draft, { revision: 'two', ...contact }));
  assert.equal(writes.length, 0);
});
test('the operator grant never follows arbitrary links, nested tenants or mutation URLs', () => {
  const req = { url, prefix: '/visit-lab/' };
  assert(agentPage(new URL(visitLab + 'details?date=2026-10-25'), req));
  for (const s of [
    '../escape',
    '../visit-lab-other/form',
    '/visit-lab/%2e%2e/other',
    'reserve?auth=token',
    'book?date=1&date=2',
    'book?next=evil',
    'login',
    'logout',
    'cancel',
    'https://elsewhere.ca/visit-lab/',
    'https://user@hugo-instagram.vercel.app/visit-lab/form',
  ]) {
    assert(!agentPage(new URL(s, url), req), s);
  }
});

test('an unfamiliar live page can use one model choice, then navigation and price checks remain deterministic', async () => {
  const { explorer } = await import('../src/server/agent-reason');
  const { tools, set, reads, writes } = isolated();
  set((s) => s.replace('Book an appointment', 'Get in the chair'));
  let observed = '';
  const quote = await quoteAgent(site, window, undefined, undefined, {
    ...tools,
    explore: (signal) =>
      explorer(signal, async (prompt, image) => {
        observed = prompt;
        assert.equal(image.length, 0);
        return 'agent.choose(0)';
      }),
  });
  assert(quote);
  assert.match(observed, /Get in the chair/);
  assert(!observed.includes('/visit-lab/'));
  assert.deepEqual(reads, ['studio', 'services', 'times', 'details']);
  assert.equal(writes.length, 0);
  const stopped = await quoteAgent(site, window, undefined, undefined, {
    ...tools,
    explore: (signal) => explorer(signal, async () => 'agent.choose(7)'),
  });
  assert.equal(stopped, undefined);
  assert.equal(writes.length, 0);
});

test('approved merchant names resolve to just one authorized branch without a pasted link', async (t) => {
  const { namedAgent } = await import('../src/server/agent-policy');
  const prior = process.env.HUGO_AGENT_SITES;
  t.after(() => {
    if (prior === undefined) delete process.env.HUGO_AGENT_SITES;
    else process.env.HUGO_AGENT_SITES = prior;
  });
  const place = {
    name: 'Seaside',
    area: 'Vancouver',
    url: 'https://seaside.ourcycles.ca/room/studio',
    prefix: '/room/',
    service: 'haircut',
    currency: 'CAD',
    timeZone: 'America/Vancouver',
    durationMinutes: 30,
  };
  const message = 'hugo book me a haircut at Seaside tomorrow afternoon';
  process.env.HUGO_AGENT_SITES = JSON.stringify([place]);
  assert.equal(namedAgent(message)?.url, place.url);
  assert(!namedAgent(message + ' if free'));
  assert(!namedAgent('cancel my haircut at Seaside'));
  process.env.HUGO_AGENT_SITES = JSON.stringify([
    place,
    { ...place, area: 'Burnaby', url: 'https://seaside.ourcycles.ca/room/other' },
  ]);
  assert(!namedAgent(message));
  assert.equal(namedAgent(message.replace('Seaside', 'Seaside in Vancouver'))?.url, place.url);
});
