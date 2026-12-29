// Isolated local Postgres. All merchant responses and Instagram events are fixtures.
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { POST } from '../src/app/api/meta/route';
import { deliverNext } from '../src/server/deliver';
import { savePreferences } from '../src/server/personal-setup';
import { processNext, type Client } from '../src/server/process';
import type { FormTransport } from '../src/server/waitlist';
import type { Message } from '../src/planner';
import type { RemoteMessage } from '../src/provider';
import { confirmation, type ConciergeVenue } from '../src/server/concierge-browser';
import { mac, seal } from '../src/server/config';
import { db, controlDb, type Thread, owner, transaction } from '../src/server/db';
import { metaBinding, metaChatId } from '../src/server/meta-config';
import type { documentHtml } from '../src/server/public-document';
import { finishSalonBooking } from '../src/server/salon-flow';
import {
  approveWebCancel,
  finishWebCancel,
  startWebCancel,
  validWebCancel,
} from '../src/server/web-agent-cancel';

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
const url = 'https://studio.example.com/cancel';
const heading = '<h1>Sample Studio, Coquitlam</h1>';
const form =
  heading +
  '<p>No cancellation fee.</p><form method="post" action="/cancel"><label>Booking reference<input type="text" name="booking_reference" required></label><button type="submit">Cancel booking</button></form>';
const receipt = heading + '<output>Booking #STU-19 cancelled.</output>';
const current = async () => true;

test('an approved private DM can cancel only its own verified booking, once even on races and lost receipts', async (t) => {
  const database = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (
    !database ||
    !['postgres:', 'postgresql:'].includes(database.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname) ||
    !/^\/[\w-]+_test$/.test(database.pathname)
  )
    throw Error('Use local test database ending in _test');
  const schema = 'web_cancel_' + randomBytes(10).toString('hex');
  database.searchParams.set('options', '-c search_path=' + schema);
  const config = JSON.stringify([{ venueId: studio.id, url }]);
  process.env = {
    NODE_ENV: 'test',
    DATABASE_URL: database.href,
    APP_SECRET: randomBytes(32).toString('hex'),
    APPROVED_SCOPE: 'bot',
    IGBOT_DIRECT_MESSAGES: '1',
    META_DM_MODE: 'active',
    HUGO_CONCIERGE: '1',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE_VENUES: JSON.stringify([studio]),
    HUGO_CANCEL_VENUES: config,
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
  const account = '17841400000000001';
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const discovered: ConciergeVenue = { ...studio, navigate: true, discoverSubmit: true };
  delete discovered.submitUrl;
  process.env.HUGO_WEB_AGENT = '1';
  for (const [peer, venue, lost] of [
    ['9007199254740993', studio, false],
    ['9007199254740994', studio, true],
    ['9007199254740996', discovered, false],
    ['9007199254740997', discovered, true],
  ] as const) {
    process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([venue]);
    const chat = metaChatId(account, peer),
      actor = mac('reservation-actor', peer);
    const senderId = mac('participant', JSON.stringify([chat, peer]));
    const thread = (
      await db().query<Thread>(
        "INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced,direct_peer,meta_recipient) VALUES ($1,'Test',false,true,true,now()-interval '5 minutes',true,$2,$3) RETURNING *",
        [chat, senderId, seal(chat, peer)],
      )
    ).rows[0];
    const id = randomUUID();
    const slot = { id: 'a'.repeat(64), start: '2099-01-02T22:00:00.000Z', priceCents: 2500 };
    const contact = { name: 'Casey Vale', phone: '+16045550123' };
    const bookingPage =
      '<h2>Booking confirmed</h2><p>Sample Studio, Coquitlam · Yoga with Lee · 2099-01-02 at 3pm · CAD $25.00</p><p>Confirmation #STU-19</p>';
    const booked = await finishSalonBooking(
      {
        kind: 'haircut',
        browserPlan: { venueId: studio.id, service: studio.service },
        timeZone: studio.timeZone,
        window: { from: '2099-01-02T20:00:00.000Z', until: '2099-01-03T00:00:00.000Z' },
        offer: { venue, slot },
        contact,
        addCalendar: true,
        delivery: { prompt: { id: 'offer', text: 'Book it?' } },
      },
      id,
      actor,
      thread,
      current,
      {
        ready: () => true,
        find: async () => [],
        busy: async () => [],
        add: current,
        book: async (_venue, s, guest, before) => {
          assert(await before());
          return { status: 'confirmed', reference: confirmation(bookingPage, venue, s, undefined, guest) };
        },
      },
    );
    assert.match(
      booked,
      /^Booked! Yoga at Sample Studio.* at 3pm for \$25 CAD with Lee\. Confirmation #STU-19\. Added to your calendar\.$/,
    );
    const prior: Message = {
      id: 'receipt',
      senderId: 'owner',
      replyTo: 'book',
      text: booked,
      at: ago(30000),
    };
    const request: Message = { id: 'request', senderId, text: 'cancel my booking', at: ago(20000) };
    const remember = async (m: Message) =>
      db().query(
        "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,status,provider_id,digest,attempted_at) VALUES ($1,$2,1,'reply',now(),'sent',$3,$4,now())",
        [chat, m.replyTo, m.id, mac('outbound', m.text)],
      );
    const c = await db().connect();
    const other = await db().connect();
    try {
      const begin = (m = request, history = [prior]) => startWebCancel(c, thread, m, m.text, history, actor);
      assert.equal(await begin(), undefined, 'no delivered receipt');
      await remember(prior);
      for (const text of [
        'cancel my reminder',
        'cancel my booking if it’s free',
        'cancel my appointment at another place',
        'don’t cancel my booking',
      ]) {
        assert.equal(await begin({ ...request, text }), undefined);
      }
      assert.equal(await begin(request, [prior, prior]), undefined, 'ambiguous receipt');
      assert(await begin({ ...request, text: 'hey Hugo, can u cancel my Sample Studio appointment?' }));
      assert.equal(await begin(request, [{ ...prior, text: booked.replace('STU-19', 'STU-18') }]), undefined);
      assert.equal(await begin({ ...request, senderId: 'other' }), undefined);
      assert.equal(
        await startWebCancel(c, { ...thread, is_group: true }, request, request.text, [prior], actor),
        undefined,
      );
      assert.equal(await startWebCancel(c, thread, request, request.text, [prior], 'other'), undefined);
      const d = await begin();
      assert(d);
      assert.match(d.question, /Sample Studio.*3pm.*yes, cancel/);
      assert(!d.question.includes('STU-19'));
      assert(!validWebCancel({ ...d, reference: 'STU-18' }, thread));
      assert(!validWebCancel(d, { ...thread, stopped: true }));
      process.env.HUGO_CANCEL_VENUES = config.replace('/cancel', '/bookings/cancel');
      assert(!validWebCancel(d, thread));
      assert.equal(await begin(), undefined);
      process.env.HUGO_CANCEL_VENUES = config;
      if (venue.discoverSubmit) {
        process.env.HUGO_WEB_AGENT = '0';
        assert(!validWebCancel(d, thread));
        process.env.HUGO_WEB_AGENT = '1';
        process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([studio]);
        assert(!validWebCancel(d, thread), 'switching checkout mode invalidates the booking proof');
        process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([venue]);
      }

      const prompt: Message = {
        id: 'question',
        senderId: 'owner',
        privateForm: true,
        replyTo: request.id,
        text: d.question,
        at: ago(10000),
      };
      const answer: Message = { id: 'confirm', senderId, text: 'yes, cancel', at: ago(2000) };
      const approve = (m = answer, p = prompt) => approveWebCancel(d, thread, m, m.text, [prior, request, p]);
      for (const text of [
        'yes',
        'cancel',
        'no',
        'yes, cancel if possible',
        'yes, cancel?',
        'yes, cancel!',
        'yes, cancel but wait',
      ]) {
        assert(!approve({ ...answer, text }));
      }
      assert(!approve({ ...answer, replyTo: prior.id }));
      assert(!approve({ ...answer, senderId: 'other' }));
      assert(!approve(answer, { ...prompt, at: ago(126000) }));
      assert(!approve(answer, { ...prompt, at: ago(22000) }), 'prompt predates the request');
      assert(!approve(answer, { ...prompt, text: 'Cancel something else?' }));
      assert(approve());
      assert(!approve(), 'approval can only be recorded once');
      const remote: RemoteMessage[] = [prior, request, prompt, answer].map((m) => ({
        ...m,
        chatId: chat,
        senderId: m.senderId === 'owner' ? account : peer,
        self: m.senderId === 'owner',
      }));
      let reads = 0,
        writes = 0;
      const transport: typeof documentHtml = async (location, post) => {
        assert.equal(location.href, url);
        if (!post) {
          reads++;
          return form;
        }
        writes++;
        assert.equal(post.body, 'booking_reference=STU-19');
        assert(post.approval.expires > Date.now() && !post.approval.dispatched);
        post.approval.dispatched = true;
        if (lost) throw Error('fixture dropped after submission');
        return receipt;
      };
      const submit = (history = remote, check = current, client = c) =>
        finishWebCancel(client, thread, d, actor, history, check, transport);
      assert.match(await submit(), /didn’t send/, 'no delivered prompt');
      await remember(prompt);
      for (let index = 0; index < remote.length; index++) {
        assert.match(await submit(remote.filter((_, i) => i !== index)), /didn’t send/);
        assert.match(
          await submit(remote.map((m, i) => (i === index ? { ...m, text: 'edited' } : m))),
          /didn’t send/,
        );
      }
      assert.match(
        await submit([...remote, { ...remote[3], id: 'next', text: 'wait', at: ago(1000) }]),
        /didn’t send/,
      );
      const tied = remote.map((m) => ({ ...m, at: remote[1].at }));
      assert.match(await submit([tied[0], tied[1], tied[3], tied[2]]), /didn’t send/);
      assert.match(await submit(remote, async () => false), /didn’t send/);
      assert.equal(reads, 0);
      let checks = 0;
      assert.match(await submit(remote, async () => ++checks < 2), /didn’t send/);
      assert.equal(reads, 1);
      if (venue.discoverSubmit) {
        let calls = 0;
        const revokeAfterRead = async () => {
          if (++calls === 2) process.env.HUGO_CANCEL_VENUES = config.replace('/cancel', '/bookings/cancel');
          return true;
        };
        assert.match(await submit(remote, revokeAfterRead), /didn’t send/);
        assert.equal(reads, 2);
        process.env.HUGO_CANCEL_VENUES = config;
      }
      assert.equal(writes, 0);
      const ordered = [remote[0], { ...remote[1], id: 'earlier', text: 'hi' }, ...remote.slice(1)];
      const results = await Promise.all([submit(ordered), submit(remote, current, other)]);
      assert.equal(writes, 1);
      assert.equal(
        results.filter((s) => s.includes('Cancelled your booking at Sample Studio.')).length,
        lost ? 0 : 1,
      );
      assert.equal(results.filter((s) => s.includes('couldn’t verify')).length, lost ? 2 : 1);
      assert.match(await submit(), /couldn’t verify/);
      assert.equal(writes, 1, 'durable duplicate guard');
    } finally {
      c.release();
      other.release();
    }
  }
  await t.test(
    'signed DM, discovered guest checkout, exact cancellation approval and a fresh merchant receipt',
    async (tc) => {
      const peer = '9007199254740995',
        secret = randomBytes(32).toString('hex'),
        token = randomBytes(32).toString('hex');
      Object.assign(process.env, {
        BOT_HANDLE: 'hugothedog.co',
        META_LOGIN: 'unified',
        META_IG_ACCOUNT_ID: account,
        META_IG_APP_ID: '100001',
        META_IG_ACCESS_TOKEN: token,
        META_APP_SECRET: secret,
        META_VERIFY_TOKEN: randomBytes(32).toString('hex'),
        HUGO_PERSONAL_SETUP: '1',
        HUGO_WEB_AGENT: '1',
        HUGO_CONCIERGE_VENUES: JSON.stringify([discovered]),
        APP_ORIGIN: 'https://bot.example',
      });
      await db().query(
        "UPDATE organizer SET active=true,account_id='fixture',self_id='fixture-self',bot_handle='hugothedog.co',enabled_at=now()-interval '5 seconds',bot_direct_since=now()-interval '5 seconds'",
      );
      await db().query(
        "UPDATE organizer SET meta_dm_key=$1,meta_dm_since=now()-interval '5 seconds',meta_credential=$2,meta_checked_at=now()",
        [metaBinding(await owner()), mac('meta-credential', token)],
      );
      await transaction((c) =>
        savePreferences(c, mac('reservation-actor', peer), {
          name: 'Casey Vale',
          phone: '+16045550123',
          area: studio.area,
        }),
      );
      const forbidden = async () => assert.fail('No Unipile requests');
      const api: Client = {
        account: forbidden,
        chat: forbidden,
        chats: forbidden,
        messages: forbidden,
        reactions: forbidden,
        send: forbidden,
      };
      const message = (id: string, text: string, self: boolean) => ({
        id,
        message: text,
        created_time: new Date().toISOString(),
        from: { id: self ? account : peer },
        to: { data: [{ id: self ? peer : account }] },
      });
      const transcript: ReturnType<typeof message>[] = [];
      const replies: string[] = [];
      const photos: string[] = [];
      let bookings = 0,
        checks = 0,
        cancellations = 0,
        reads = 0;
      tc.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
        const endpoint = new URL(input);
        assert.equal(endpoint.origin, 'https://graph.facebook.com');
        if (init.method === 'GET') {
          if (endpoint.pathname.endsWith('/conversations'))
            return Response.json({
              data: [{ id: 'correct', participants: { data: [{ id: account }, { id: peer }] } }],
            });
          assert.equal(endpoint.pathname, '/v27.0/correct');
          checks++;
          return Response.json({ id: 'correct', messages: { data: [...transcript].reverse() } });
        }
        assert.equal(init.method, 'POST');
        assert.equal(endpoint.pathname, '/v27.0/' + account + '/messages');
        const body = JSON.parse(String(init.body));
        assert.equal(body.recipient.id, peer);
        if (body.sender_action) return Response.json({ recipient_id: peer });
        if (body.message.attachment?.type === 'image') {
          const url = body.message.attachment.payload.url;
          assert.match(url, /^https:\/\/bot\.example\/api\/hugo-confirmation\/[\w-]{43}\.png$/);
          photos.push(url);
          const id = 'photo-' + photos.length;
          transcript.push(message(id, '', true));
          return Response.json({ recipient_id: peer, message_id: id });
        }
        replies.push(body.message.text);
        const id = 'out-' + replies.length;
        transcript.push(message(id, body.message.text, true));
        return Response.json({ recipient_id: peer, message_id: id });
      });
      const transport: FormTransport = async (location, post) => {
        assert.equal(location.href, url);
        if (!post) {
          reads++;
          return form;
        }
        assert.equal(post.body, 'booking_reference=STU-19');
        post.approval.dispatched = true;
        cancellations++;
        return receipt;
      };
      transport.salon = {
        ready: () => true,
        find: async (v, w) => [
          {
            id: 'a'.repeat(64),
            start: new Date(Date.parse(w.from) + 3 * 3600000).toISOString(),
            priceCents: 2500,
          },
        ],
        book: async (v, s, guest, before) => {
          assert.deepEqual(v, discovered);
          assert.deepEqual(guest, { name: 'Casey Vale', phone: '+16045550123' });
          assert(await before());
          bookings++;
          return { status: 'confirmed', reference: 'STU-19' };
        },
        busy: async () => [],
        add: current,
      };
      async function turn(text: string) {
        const before = replies.length;
        const mid = 'in-' + before;
        transcript.push(message(mid, text, false));
        const messaging = [
          { sender: { id: peer }, recipient: { id: account }, timestamp: Date.now(), message: { mid, text } },
        ];
        const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, messaging }] });
        const signature = createHmac('sha256', secret).update(body).digest('hex');
        const response = await POST(
          new Request('https://bot.example/api/meta', {
            method: 'POST',
            body,
            headers: { 'x-hub-signature-256': 'sha256=' + signature },
          }),
        );
        assert.equal(response.status, 200);
        assert(await processNext(api, undefined, transport), text);
        assert(await deliverNext(api, undefined, transport), text);
        assert.equal(await deliverNext(api, undefined, transport), false);
        assert.equal(replies.length, before + 1, text);
        return replies.at(-1)!;
      }
      assert.match(
        await turn('hugo book me a yoga class at Sample Studio tomorrow afternoon'),
        /Sample Studio.*3pm.*Lee.*Works for u/i,
      );
      assert.match(await turn('yea'), /Booked! Yoga.*Lee.*STU-19/);
      assert.equal(photos.length, 1);
      assert.deepEqual([bookings, checks, reads, cancellations], [1, 1, 0, 0]);
      // Move the quote approval into the previous rate-limit window. Its
      // two Graph reads would otherwise exhaust the one-second bucket.
      await db().query("UPDATE bot_provider_calls SET started_at=started_at-interval '2 seconds'");
      assert.match(
        await turn('Hugo, can you cancel my booking?'),
        /Cancel Yoga at Sample Studio.*3pm.*yes, cancel/,
      );
      assert.match(await turn('no'), /didn’t send a cancellation/);
      assert.deepEqual([reads, cancellations], [0, 0]);
      assert.match(await turn('cancel my yoga class'), /Cancel Yoga at Sample Studio.*3pm.*yes, cancel/);
      assert.match(await turn('yes, cancel'), /Cancelled your booking at Sample Studio/);
      assert.equal(photos.length, 1, 'cancellation cannot trigger another booking photo');
      assert.deepEqual([bookings, checks, reads, cancellations], [1, 2, 1, 1]);
      assert.equal(
        (await db().query('SELECT 1 FROM bot_actions WHERE chat_id=$1', [metaChatId(account, peer)]))
          .rowCount,
        0,
      );
      assert.doesNotMatch(replies.join(' '), /Casey|5550123/);
    },
  );
});
