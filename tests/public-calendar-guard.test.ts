import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Resolver } from 'node:dns/promises';
import https, { type RequestOptions } from 'node:https';
import { Writable, Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import type { Page } from 'playwright';
import {
  calendarCooldown,
  calendarProvider,
  CalendarLimited,
  PublicCalendarCooldown,
  PublicCalendarReads,
  retryDelayMs,
  setmoreProvider,
  watchCalendar,
} from '../src/server/public-calendar-guard';
import { nearbyOpening } from '../src/server/local-haircut-flow';
import { localBookingPlaces } from '../src/server/local-booking-places';
import { publicHaircutSlots, readSetmoreCalendar } from '../src/server/salon-setmore';
import type { Thread } from '../src/server/db';

function sandbox(t: TestContext) {
  const old = process.env;
  process.env = { NODE_ENV: 'test', HUGO_WEB_ENABLED: '1', HUGO_LOCAL_AVAILABILITY: '1' };
  t.after(() => {
    process.env = old;
  });
}
const thread = { id: 'meta:fixture' } as Thread;
const window = { from: '2099-01-02T19:00:00Z', until: '2099-01-03T00:00:00Z' };
const next = localBookingPlaces.find((p) => p.id === 'nextcut')!;
const other = localBookingPlaces.find((p) => p.id === 'blurred')!;
test('a first-party 429 reads the date header and prevents a second request or spend', async (t) => {
  sandbox(t);
  const shop = localBookingPlaces.find((p) => p.id === 'vancut')!;
  const host = calendarProvider(shop.bookingUrl);
  const now = Date.parse('2026-11-10T08:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  let attempts = 0,
    charged = 0;
  t.mock.method(Resolver.prototype, 'resolve4', async () => ['93.184.216.34']);
  t.mock.method(https, 'request', (url: URL, opts: RequestOptions, respond: (res: Readable) => void) => {
    assert.equal(url.href, shop.bookingUrl);
    assert.equal(opts.method, 'GET');
    attempts++;
    return new Writable({
      final(done) {
        respond(
          Object.assign(Readable.from([]), {
            statusCode: 429,
            headers: { 'retry-after': new Date(now + 90000).toUTCString() },
          }),
        );
        done();
      },
    });
  });
  for (let i = 0; i < 2; i++) {
    const out = await nearbyOpening(thread, 'actor', [shop], window, undefined, async () => {
      charged++;
      return 1;
    });
    assert(out.text.includes(shop.bookingUrl));
    assert.equal(out.draft, undefined);
  }
  assert.equal(attempts, 1);
  assert.equal(charged, 1);
  t.mock.timers.tick(89999);
  assert(calendarCooldown.paused(host));
  assert(!calendarCooldown.paused(setmoreProvider));
  t.mock.timers.tick(1);
  assert(!calendarCooldown.paused(host));
});
test('provider cooldown accepts integer and HTTP date delays with bounded defaults', () => {
  const now = Date.parse('2026-11-10T08:30:00Z');
  assert.equal(retryDelayMs(' 33 ', now), 33000);
  assert.equal(retryDelayMs(new Date(now + 77000).toUTCString(), now), 77000);
  assert.equal(retryDelayMs(new Date(now - 5000).toUTCString(), now), 1000);
  for (const input of [undefined, '', '-2', '2.1', 'not a date'])
    assert.equal(retryDelayMs(input, now), 60000);
  assert.equal(retryDelayMs('99999999999999999', now), 86400000);
  assert.equal(calendarProvider('https://sub.setmore.com/'), setmoreProvider);
  assert.notEqual(calendarProvider('https://notsetmore.com/'), setmoreProvider);
});
test('shared cooldown ledger preserves the longest wait across workers and contains no user data', async (t) => {
  sandbox(t);
  process.env.DATABASE_URL = 'fixture-only';
  const global = globalThis as typeof globalThis & { igbotControl?: unknown };
  const original = global.igbotControl;
  t.after(() => {
    global.igbotControl = original;
  });
  const messages: string[] = [];
  let stored = 0;
  global.igbotControl = {
    query: async (sql: string, [key, until]: [string, Date]) => {
      messages.push(key);
      if (sql.includes('INSERT')) {
        assert.match(sql, /greatest/);
        stored = Math.max(stored, +until);
      }
      return { rows: stored ? [{ retry_at: new Date(stored) }] : [] };
    },
  };
  const leader = new PublicCalendarCooldown();
  const follower = new PublicCalendarCooldown();
  await leader.limit(calendarProvider(next.bookingUrl), '40');
  const hold = stored;
  await leader.limit(setmoreProvider, '2');
  assert.equal(stored, hold);
  assert.equal(await follower.blocked(calendarProvider(other.bookingUrl)), true);
  assert.deepEqual(messages, ['calendar:setmore.com', 'calendar:setmore.com', 'calendar:setmore.com']);
  global.igbotControl = {
    query: async () => {
      throw Error('offline');
    },
  };
  assert.equal(await follower.blocked('independent.test'), true);
});
test('pending anonymous reads coalesce across users before browser spend, with no completed cache', async (t) => {
  sandbox(t);
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let reads = 0,
    spend = 0;
  const run = (who: string) =>
    nearbyOpening(
      { ...thread, id: 'meta:' + who },
      who,
      [next],
      window,
      async (p) => {
        reads++;
        started.resolve();
        await finish.promise;
        return [
          {
            observedAt: new Date().toISOString(),
            start: '2099-01-02T22:00:00Z',
            priceCents: 2700,
            staff: 'Andy',
            service: p.service,
            bookingUrl: p.bookingUrl,
          },
        ];
      },
      async (_t, _a, n) => {
        spend += n;
        return n;
      },
    );
  const first = run('a');
  await started.promise;
  const second = run('b');
  await new Promise((resolve) => setImmediate(resolve));
  finish.resolve();
  const answers = await Promise.all([first, second]);
  assert.deepEqual(answers[0], answers[1]);
  assert.match(answers[0].text, /with Andy/);
  assert.equal(reads, 1);
  assert.equal(spend, 1);
  await run('c');
  assert.equal(spend, 2);
  assert.equal(reads, 2);
});
test('cross-batch merging isolates private loads, handles partial admission and forgets failed reads', async () => {
  const group = new PublicCalendarReads<{ value: number }>();
  let n = 0;
  const job = { key: 'public', read: async () => [{ value: ++n }] };
  const funds: number[] = [];
  const spend = async (count: number) => {
    funds.push(count);
    return count;
  };
  const one = group.batch([job], spend);
  const two = group.batch([job, { read: job.read }], spend);
  const [a, b, c] = await Promise.all([...one, ...two]);
  assert.deepEqual(funds, [1, 1]);
  assert.equal(a[0].value, b[0].value);
  assert.notEqual(a[0].value, c[0].value);
  a[0].value = 100;
  assert.notEqual(a[0].value, b[0].value);
  const denied = group.batch([job, { key: 'second', read: job.read }], async () => 1);
  await Promise.all([denied[0], assert.rejects(denied[1], CalendarLimited)]);
  await assert.rejects(group.batch([job], async () => Number.NaN)[0], CalendarLimited);
  await assert.rejects(
    group.batch([job], async () => {
      throw Error('db offline');
    })[0],
    /offline/,
  );
  await group.batch([job], spend)[0];
  assert.equal(n, 4);
});
test('429 on an embedded slot request halts the read, hands off all shop links, and gates fresh checkout', async (t) => {
  sandbox(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-10T08:30:00Z') });
  const stream = new EventEmitter();
  const page = stream as unknown as Page;
  const emit = (url: string) =>
    stream.emit('response', { status: () => 429, url: () => url, headers: () => ({ 'retry-after': '27' }) });
  const read = watchCalendar(page, async () => {
    emit('https://unrelated.test/');
    assert.equal(calendarCooldown.paused(setmoreProvider), false);
    emit('https://cbphandlers.setmore.com/handlers/graphql?operation=GetSlots');
    return [{ value: 1 }];
  });
  await assert.rejects(read, CalendarLimited);
  assert.equal(stream.listenerCount('response'), 0);
  let spent = 0;
  for (const shop of [next, other]) {
    const answer = await nearbyOpening(
      thread,
      'owner',
      [shop],
      window,
      async () => {
        spent++;
        return [];
      },
      async () => {
        spent++;
        return 1;
      },
    );
    assert(answer.text.includes(shop.bookingUrl));
    assert.match(answer.text, /Nothing booked/);
    assert.equal(answer.draft, undefined);
  }
  await assert.rejects(
    publicHaircutSlots(window, async () => {
      spent++;
      return 1;
    }),
    CalendarLimited,
  );
  await assert.rejects(readSetmoreCalendar(page, window), CalendarLimited);
  assert.equal(spent, 0);
  t.mock.timers.tick(26999);
  assert.equal(calendarCooldown.paused(setmoreProvider), true);
  t.mock.timers.tick(1);
  assert.equal(calendarCooldown.paused(setmoreProvider), false);
});
