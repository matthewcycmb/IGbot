// Real local booking claims with isolated merchant fixtures. No network submissions.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { ConfirmationImage } from '../src/server/confirmation-image';
import { controlDb, db, type Thread } from '../src/server/db';
import { finishLinked, type LinkedDraft } from '../src/server/linked-checkout';
import { finishSalonBooking } from '../src/server/salon-flow';
import type { SalonReceipt, SalonVenue } from '../src/server/salon-types';

test('only verified live bookings emit the public image fields', async (t) => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    !/^\/[\w-]+_test$/.test(url.pathname)
  )
    throw Error('Use a local test database ending in _test');
  const schema = 'image_receipt_' + randomBytes(10).toString('hex');
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env = {
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    APPROVED_SCOPE: 'bot',
    APP_SECRET: randomBytes(32).toString('hex'),
    HUGO_CONCIERGE: '1',
    HUGO_WEB_ENABLED: '1',
    HUGO_WEB_AGENT: '1',
  };
  await db().query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await db().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await Promise.all([db().end(), controlDb().end()]);
    }
  });
  assert.equal((await db().query('SELECT current_schema() AS name')).rows[0].name, schema);
  await db().query(await readFile(new URL('../scripts/schema.sql', import.meta.url), 'utf8'));
  t.mock.method(globalThis, 'fetch', async () => assert.fail('No live requests'));

  const venue: SalonVenue = {
    id: 'guest-cedar',
    name: 'Cedar Studio',
    area: 'Coquitlam',
    url: 'https://studio.example.com/booking',
    timeZone: 'America/Vancouver',
    currency: 'CAD',
    durationMinutes: 30,
  };
  const slot = { id: 'a'.repeat(64), start: '2099-01-02T22:00:00.000Z', priceCents: 2500 };
  const window = { from: slot.start, until: '2099-01-02T23:00:00.000Z' };
  const contact = { name: 'Example Guest', phone: '+16045550123' };
  const delivery = { prompt: { id: 'prior', text: 'Book it?' }, approval: 'yes' };
  const expected = {
    kind: 'booking',
    venue: venue.name,
    area: venue.area,
    timeZone: venue.timeZone,
    start: slot.start,
    practice: false,
  };
  const cards: ConfirmationImage[] = [];
  const record = (data: ConfirmationImage) => {
    cards.push(data);
  };
  const verified = { status: 'confirmed', reference: 'PRIVATE-REF' } as const;
  const current = async () => true;

  const table = { ...venue, service: 'table', staff: 'Example Staff' };
  const linked = (
    receipt: SalonReceipt,
    target: LinkedDraft['target'] = { kind: 'guest', venue: table, party: 4, offer: slot },
    authorize = true,
  ) =>
    finishLinked(
      { kind: 'linked', zone: venue.timeZone, expect: 'confirm', values: contact, window, delivery, target },
      randomUUID(),
      randomUUID(),
      'chat',
      current,
      {
        find: async () => [],
        cal: async () => undefined,
        submitCal: async () => assert.fail(),
        add: current,
        submit: async (_v, _s, _guest, before) => {
          if (authorize) assert(await before());
          return receipt;
        },
      },
      record,
    );
  await t.test(
    'linked tables share no guest data, staff name, URLs, slot ID or confirmation code',
    async () => {
      assert.match(await linked(verified), /^Booked!/);
      assert.deepEqual(cards.splice(0), [{ ...expected, service: 'table', partySize: 4 }]);
    },
  );
  await t.test('ambiguous, missing, unauthorized and practice receipts emit nothing', async () => {
    for (const result of [
      { status: 'uncertain' },
      { status: 'confirmed', reference: 'pending' },
      { status: 'failed' },
    ] as const)
      assert.doesNotMatch(await linked(result), /^Booked!/);
    assert.doesNotMatch(await linked(verified, undefined, false), /^Booked!/);
    const base = 'https://hugo-instagram.vercel.app/guest/cedar/';
    assert.match(
      await linked(
        { ...verified, reference: 'HX123' },
        {
          kind: 'guest',
          venue: { ...table, url: base + 'services', submitUrl: base + 'book' },
          party: 4,
          offer: slot,
        },
      ),
      /^Practice/,
    );
    await linked(verified, { kind: 'guest', venue: table, offer: slot });
    assert.deepEqual(cards, []);
  });

  const thread = (
    await db().query<Thread>(
      "INSERT INTO threads(id,name,is_group,selected,started_at,synced) VALUES ('chat','test',false,true,now(),true) RETURNING *",
    )
  ).rows[0];
  const salon = (
    receipt: SalonReceipt,
    shop = venue,
    callback: (data: ConfirmationImage) => void = record,
  ) => {
    process.env.HUGO_SALON_VENUES = JSON.stringify([shop]);
    return finishSalonBooking(
      { kind: 'haircut', timeZone: shop.timeZone, window, offer: { venue: shop, slot }, contact, delivery },
      randomUUID(),
      randomUUID(),
      thread,
      current,
      {
        ready: () => true,
        find: async () => [],
        busy: async () => [],
        add: current,
        book: async (_v, _s, _guest, before) => {
          assert(await before());
          return receipt;
        },
      },
      callback,
    );
  };
  await t.test(
    'salons emit one minimal card on success, and none on uncertain or sandbox bookings',
    async () => {
      assert.match(await salon(verified), /^Booked!/);
      assert.deepEqual(cards.splice(0), [{ ...expected, service: 'haircut' }]);
      assert.doesNotMatch(await salon({ status: 'uncertain' }), /^Booked!/);
      process.env.HUGO_SALON_SQUARE_ENV = 'sandbox';
      assert.match(
        await salon(verified, {
          ...venue,
          square: {
            locationId: 'fixture',
            serviceVariationId: 'cut',
            teamMemberId: 'staff',
            noDeposit: true,
          },
        }),
        /^Booked!/,
      );
      assert.deepEqual(cards, []);
    },
  );
  await t.test(
    'optional attachment failure preserves the verified booking and hides exception details',
    async () => {
      const warn = t.mock.method(console, 'warn', () => {});
      assert.match(
        await salon(verified, venue, () => {
          throw Error('private details');
        }),
        /^Booked!/,
      );
      assert.equal(warn.mock.callCount(), 1);
      assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /private details/);
    },
  );
});
