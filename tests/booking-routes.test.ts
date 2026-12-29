// This is an offline intent audit, not a count of completed bookings. Stop
// queued jobs at the search boundary. Never run an external browser or call.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { PoolClient } from 'pg';
import { formTurn } from '../src/server/form-flow';
import { requestAction } from '../src/server/bot-actions';
import type { Draft } from '../src/server/action-intent';
import { computerRequest } from '../src/server/computer-request';
import type { Thread } from '../src/server/db';
import { matchBrowserPlan, purchaseHandoff } from '../src/server/concierge-routing';
import { phoneIntent } from '../src/server/concierge-phone';
import { matchMerchantLink } from '../src/server/concierge-link';
import { partnerRequest } from '../src/server/concierge-partner';
import type { Message } from '../src/planner';

const original = process.env;
const now = '2099-01-02T18:00:00Z';
const venue = {
  id: 'bistro',
  name: 'Cedar Bistro',
  service: 'restaurant',
  area: 'Vancouver',
  url: 'https://bistro.samplefixtures.ca/reservations',
  durationMinutes: 75,
  currency: 'CAD',
  timeZone: 'America/Vancouver',
};
const salons = [
  ['yoga class', 'Pine Yoga'],
  ['massage', 'Forest Spa'],
  ['oil change', 'Pine Auto'],
  ['dog grooming', 'Pine Pets'],
].map(([service, name], i) => ({
  ...venue,
  name,
  service,
  id: 'service' + i,
  url: 'https://shop.samplefixtures.ca/' + i,
}));
const thread: Thread = {
  id: 'meta:fixture',
  is_group: false,
  bot_approved: true,
  selected: true,
  muted: false,
  stopped: false,
  name: 'Private check',
  direct_peer: 'guest',
  started_at: new Date('2099-01-01'),
  plans: [],
  history: null,
  history_until: null,
  synced: true,
  sync_attempts: 0,
};
const message = (text: string): Message => ({ text, id: 'request', senderId: 'guest', at: now });

beforeEach((t) => {
  assert.ok('mock' in t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  t.mock.method(globalThis, 'fetch', () => assert.fail('No network traffic in the route audit'));
  process.env = {
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    APP_SECRET: 'offline-only-'.repeat(4),
    BOT_HANDLE: 'hugothedog.co',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
    HUGO_SALON_SETMORE: '1',
    HUGO_CONCIERGE_VENUES: JSON.stringify([venue, ...salons]),
    IGBOT_SHOP_DOMAIN: 'store.samplefixtures.ca',
  };
});
after(() => {
  process.env = original;
});

// Form state is encrypted and read back by the production handlers. The only
// allowed persistence here is a single pending question, held in memory.
function inbox(group = false, voice = false) {
  let draft: { id: string; payload: Buffer; sources: string[]; created_at: Date } | undefined;
  const db = {
    query: async (sql: string, args: unknown[]) => {
      if (sql.startsWith('SELECT id,payload,sources,created_at FROM bot_actions'))
        return { rows: draft ? [draft] : [] };
      if (sql.startsWith('INSERT INTO bot_actions') && sql.includes("'draft'")) {
        draft = {
          id: args[0] as string,
          sources: args[3] as string[],
          payload: args[4] as Buffer,
          created_at: new Date(),
        };
        return { rowCount: 1, rows: [] };
      }
      if (sql.startsWith('DELETE FROM bot_actions') && draft?.id === args[0]) {
        draft = undefined;
        return { rowCount: 1, rows: [] };
      }
      throw Error('Unexpected database operation ' + sql.slice(0, 60));
    },
  } as unknown as PoolClient;
  const recent: Message[] = [];
  return {
    db,
    hasDraft: () => !!draft,
    turn: async (text: string) => {
      const source = { ...message(text), id: 'm' + recent.length };
      const answer = await formTurn(
        db,
        { ...thread, is_group: group },
        source,
        text,
        recent,
        'actor',
        async () => true,
        Object.assign(async () => assert.fail('No document reads'), {
          salon: {
            ready: () => true,
            find: async () => assert.fail(),
            book: async () => assert.fail(),
            publicSlots: async () => assert.fail(),
            busy: async () => assert.fail(),
            add: async () => assert.fail(),
          },
          concierge: {
            enabled: () => voice,
            start: async () => assert.fail(),
            check: async () => assert.fail(),
          },
        }),
      );
      if (!answer) return;
      if ('run' in answer) return 'SEARCH_QUEUED';
      assert.ok(!answer.form?.submit, text);
      assert.doesNotMatch(
        answer.text,
        /booked!|confirmation #|placed your order|i called|tickets? confirmed/i,
      );
      recent.push(source, {
        senderId: 'owner',
        id: 'a' + recent.length,
        text: answer.text,
        at: source.at,
        replyTo: source.id,
        privateForm: answer.form ? true : undefined,
      });
      return answer.text;
    },
  };
}
test('private DM routes use public checkout links or read-only discovery without submitting', async () => {
  const movie = 'hugo get me movie tickets at Cineplex Coquitlam';
  const zip = 'hugo find pizza for pickup in 10001';
  process.env.HUGO_MEALME_SEARCH = '1';
  process.env.MEALME_API_KEY = 'fixture';
  assert.match((await inbox().turn(movie))!, /cineplex\.com\/theatre\//);
  assert.match((await inbox().turn('hugo find barbers on Fresha in Coquitlam'))!, /fresha\.com\/lp\//);
  assert.equal(await inbox().turn(zip), 'SEARCH_QUEUED');
  assert.doesNotMatch((await inbox(true).turn(movie)) ?? '', /cineplex\.com/);
  assert.notEqual(await inbox(true).turn(zip), 'SEARCH_QUEUED');
});
test('takeout and delivery are not table reservations', async () => {
  for (const text of [
    'book dinner for pickup at Cedar Bistro for 4 tomorrow at 7pm',
    'get me dinner from Kosoo Robson delivered tonight',
    'can u order sushi to go for 2?',
    'get us take-away from Cedar Bistro',
    'order wings on DoorDash',
    'order lunch for pick-up tomorrow',
    'please order pizza for delivery',
    'buy two burgers for carryout',
    'book dinner at Kosoo Robson for pickup tonight',
  ]) {
    assert.equal(matchBrowserPlan(text), undefined, text);
    assert.equal(phoneIntent(text), undefined, text);
    assert.equal(matchMerchantLink(text + ' ' + venue.url), undefined, text);
    const chat = inbox(false, true);
    assert.match((await chat.turn(text)) ?? '', /place the order/, text);
    assert.equal(chat.hasDraft(), false);
  }
});
test('movie checkout is a handoff even when the cinema serves dinner', async () => {
  for (const text of [
    'book 4 dinner movie tickets at Cedar Bistro tomorrow at 7pm',
    'buy two tickets at Cineplex',
    'reserve seats for the late screening',
    'order a cinema ticket',
    'get us movie tickets tonight',
  ]) {
    assert.equal(matchBrowserPlan(text), undefined, text);
    assert.equal(phoneIntent(text), undefined, text);
    const reply = await inbox().turn(text);
    assert.match(reply ?? '', /pick seats/, text);
    assert.equal(!!reply?.includes('https://www.cineplex.com/'), text.includes('Cineplex'));
  }
});
test('an authorized table search still excludes pickup, delivery and tickets', () => {
  Object.assign(process.env, {
    OPENTABLE_CLIENT_ID: 'fixture',
    OPENTABLE_CLIENT_SECRET: 'fixture',
    IGBOT_OPENTABLE_LIVE: '1',
    IGBOT_OPENTABLE_RESTAURANTS: '{"Cedar Bistro, Vancouver":123}',
  });
  const search = (task: string) =>
    partnerRequest('check OpenTable for ' + task + ' at Cedar Bistro tomorrow at 7pm', now);
  assert.ok(search('a table for 4'));
  assert.equal(search('dinner takeout for 4'), undefined);
  assert.equal(search('lunch delivery for 2'), undefined);
  assert.equal(search('dinner show tickets for 3'), undefined);
});
test('change of intent during a draft clears the old web or voice request', async () => {
  for (const [text, correction] of [
    ['reserve a table at Cedar Bistro', 'actually takeout for 4'],
    ['book dinner at Kosoo Robson tonight', 'yea for delivery'],
    ['reserve dinner at Cedar Bistro', 'I meant tickets for a screening'],
    ['get me a table at Kosoo Robson', 'just pickup instead'],
  ]) {
    const chat = inbox(false, true);
    assert.match((await chat.turn(text)) ?? '', /how many/i, text);
    assert.equal(chat.hasDraft(), true);
    assert.match((await chat.turn(correction)) ?? '', /stopped the table request/i, correction);
    assert.equal(chat.hasDraft(), false);
    assert.equal(await chat.turn('yes'), undefined);
  }
});
test('ordinary discussion, reminders, travel, unrelated purchases and contact requests retain their own routes', () => {
  for (const text of [
    'can you recommend takeout nearby?',
    'get me the pickup menu at Cedar Bistro',
    'where should we order pizza for delivery?',
    'remind me to buy 2 cinema tickets',
    'get me the delivery status',
    'I already ordered takeout',
    'book a ride to the movie theatre',
    'buy an airport pickup ticket',
    'order a chair for delivery',
    'get me showtimes on Cineplex',
    'get me the phone number for pickup at Kosoo Robson',
    'do not order food for delivery',
    'buy a movie ticket if it is cheap',
    'order https://store.samplefixtures.ca/products/shirt?variant=12',
  ])
    assert.equal(purchaseHandoff(text), undefined, text);
  assert.equal(phoneIntent('get me a table at Kosoo Robson for two')?.place, 'Kosoo Robson, Vancouver');
});
test('supported appointment and restaurant messages request missing details or queue a read only', async () => {
  const checks: [string, RegExp][] = [
    ['book me a haircut tomorrow afternoon', /specific barber/i],
    ['book me a haircut somewhere nearby tomorrow at 2pm', /city or neighbourhood/i],
    ['book a haircut at 100 Stars in Coquitlam tomorrow afternoon', /^SEARCH_QUEUED$/],
    ['reserve a table for 4 at Cedar Bistro tomorrow at 7pm', /^SEARCH_QUEUED$/],
    ['book a table tomorrow at 7pm ' + venue.url, /how many/i],
    ['reserve dinner at Cedar Bistro for 3', /day and time/i],
    ['schedule a massage at Forest Spa tomorrow at 2pm', /^SEARCH_QUEUED$/],
    ['book an oil change at Pine Auto tomorrow morning', /^SEARCH_QUEUED$/],
    ['book a yoga class at Pine Yoga', /day and time/i],
    ['book dog grooming at Pine Pets tomorrow afternoon', /^SEARCH_QUEUED$/],
    ['book a haircut and a shave tonight', /one service/i],
    ['get me a table at Kosoo Robson for 2 tonight', /calling is off/i],
    ['what’s the street address of 100 stars in coquitlam?', /403-100 Schoolhouse St/i],
  ];
  for (const [text, expected] of checks) assert.match((await inbox().turn(text)) ?? '', expected, text);
  assert.match((await inbox(true).turn('book a haircut tomorrow morning')) ?? '', /dm me/i);
});
test('unsupported or sensitive bookings lead to public-link prompts, no personal intake', async () => {
  for (const text of [
    'book me a dentist after lunch',
    'schedule an eye exam',
    'book a blood test tomorrow',
    'get me a physiotherapy appointment',
    'book a check-up with my doctor',
  ]) {
    const chat = inbox();
    const reply = await chat.turn(text);
    assert.match(reply ?? '', /keep medical and personal details on their site/i, text);
    assert.equal(chat.hasDraft(), false);
  }
  for (const text of [
    'book a tattoo on my birthday',
    'schedule a driving lesson',
    'arrange a tire change',
    'book a manicure for Saturday',
    'sign me up for a spin class',
    'book an appointment tomorrow',
    'join the waitlist for the new opening',
    'sign me up for a ceramics workshop',
  ]) {
    const chat = inbox();
    assert.match((await chat.turn(text)) ?? '', /link\?/i, text);
    assert.equal(chat.hasDraft(), false);
  }
});
test('read-only public information routes preserve the actual destination and goal', () => {
  for (const [text, host, goal] of [
    ['check showtimes on Cineplex', 'www.cineplex.com', 'showtimes'],
    ['find sailing schedules on BC Ferries', 'www.bcferries.com', 'sailing schedules'],
    ['look up parking rates on YVR', 'www.yvr.ca', 'parking rates'],
    ['open White Spot and find the menu', 'www.whitespot.ca', 'menu'],
    ['check exhibitions at Vancouver Art Gallery', 'www.vanartgallery.bc.ca', 'exhibitions'],
    ['look up bus fares on TransLink', 'www.translink.ca', 'bus fares'],
    ['find opening hours on Grouse Mountain', 'www.grousemountain.com', 'opening hours'],
  ]) {
    const task = computerRequest(text);
    assert.deepEqual(task, { host, goal, desktop: false }, text);
  }
  for (const text of [
    'open Cineplex and buy tickets',
    'open Canada and upload my passport',
    'open White Spot and submit the order',
    'open YVR and log in',
    'open TransLink and pay my fare',
  ])
    assert.equal(typeof computerRequest(text), 'string', text);
});
test('offline model fixtures exercise real DM handoffs, with correct passenger counts, dates and cart quantities', async () => {
  const blank: Draft = {
    kind: 'ignore',
    date: null,
    area: null,
    subject: null,
    count: null,
    time: null,
    end: null,
    roundTrip: false,
    from: null,
    to: null,
    preferences: null,
  };
  const cart = 'https://store.samplefixtures.ca/products/hoodie?variant=1234';
  for (const [text, fields, expected] of [
    [
      'book a hotel in Toronto for 2 on January 5 to 9',
      { kind: 'stay', area: 'Toronto', count: 2, date: '2099-01-05', end: '2099-01-09' },
      /airbnb\.ca\/s\/Toronto\/homes\?checkin=2099-01-05&checkout=2099-01-09&adults=2/,
    ],
    [
      'book an airbnb in Montreal for 3 from January 6',
      { kind: 'stay', area: 'Montreal', count: 3, date: '2099-01-06' },
      /checking out/i,
    ],
    [
      'book me a flight from YVR to YYZ on Jan 6',
      { kind: 'flight', from: 'YVR', to: 'YYZ', date: '2099-01-06', count: 1 },
      /kayak\.com\/flights\/YVR-YYZ\/2099-01-06/,
    ],
    [
      'find flights from YYC to CDG on Jan 5 returning Jan 9 for two adults',
      {
        kind: 'flight',
        from: 'YYC',
        to: 'CDG',
        date: '2099-01-05',
        end: '2099-01-09',
        count: 2,
        roundTrip: true,
      },
      /YYC-CDG\/2099-01-05\/2099-01-09\/2adults/,
    ],
    [
      'book me a return flight from YYZ to LAX on Jan 5',
      { kind: 'flight', from: 'YYZ', to: 'LAX', date: '2099-01-05', roundTrip: true, count: 1 },
      /fly back/i,
    ],
    [
      'buy a red bicycle helmet',
      { kind: 'purchase', subject: 'red bicycle helmet', count: 1 },
      /tbm=shop&q=red\+bicycle\+helmet/,
    ],
    ['order wool socks', { kind: 'purchase', subject: 'wool socks' }, /how many/i],
    ['order 3 ' + cart, null, /\/cart\/1234:3\?storefront=true/],
    ['buy ' + cart.replace('store.', 'other.'), null, /plain text/i],
    ['purchase 0 ' + cart, null, /plain text/i],
  ] as [string, Partial<Draft> | null, RegExp][]) {
    const chat = inbox();
    assert.equal(await chat.turn(text), undefined, text);
    let calls = 0;
    const answer = await requestAction(chat.db, thread, message(text), text, undefined, now, async () => {
      calls++;
      return { ...blank, ...fields };
    });
    assert.equal(calls, fields ? 1 : 0, text);
    assert.match(answer ?? '', expected, text);
    assert.doesNotMatch(answer ?? '', /booked!|purchased|charged|order placed/i);
  }
});
