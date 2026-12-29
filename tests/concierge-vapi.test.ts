import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import {
  checkVapiCall,
  startVapiCall,
  vapiConfigured,
  vapiVenues,
  verifyVapiConfig,
  type ConciergeCall,
} from '../src/server/concierge-vapi';

const source = '00000000-0000-4000-8000-000000000001';
const callId = '00000000-0000-4000-8000-000000000002';
const key = 'test-credential-not-for-production';
const from = { id: source, number: '+16045550111', provider: 'twilio', status: 'active' };
const order: ConciergeCall = {
  place: 'Kosoo Robson, Vancouver',
  date: '2038-01-14',
  time: '19:30',
  party: 2,
  name: 'Sam Lee',
  phone: '+16045550199',
};
const readback = 'Confirmed: table for 2 on January 14, 2038 at 7:30 PM under Sam Lee.';
const host = (message: string) => ({ role: 'user', message });
const bot = (message: string) => ({ role: 'bot', message });
const end = { status: 'ended', endedReason: 'customer-ended-call' };
type Posted = {
  name: string;
  customer: { number: string };
  phoneNumberId: string;
  assistant: {
    firstMessage: string;
    maxDurationSeconds: number;
    model: { messages: { content: string }[] };
    artifactPlan: {
      recordingEnabled: boolean;
      loggingEnabled: boolean;
      pcapEnabled: boolean;
      transcriptPlan: { enabled: boolean };
    };
  };
};

// Every request uses an in-memory fake. The test never loads a local env file.
function fake(t: TestContext) {
  Object.assign(process.env, { HUGO_VAPI_LIVE: '1', VAPI_PRIVATE_KEY: key, VAPI_PHONE_NUMBER_ID: source });
  delete process.env.HUGO_VAPI_VENUES;
  const requests: string[] = [];
  const posts: Posted[] = [];
  const responses = {
    source: () => Response.json(from),
    submit: () => Response.json({ id: callId }, { status: 201 }),
    call: () => Response.json({}),
  };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + key);
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal);
    const method = options.method;
    const request = method + ' ' + url;
    requests.push(request);
    if (request === 'GET https://api.vapi.ai/phone-number/' + source) return responses.source();
    if (request === 'POST https://api.vapi.ai/call') {
      posts.push(JSON.parse(String(options.body)));
      return responses.submit();
    }
    if (request === 'GET https://api.vapi.ai/call/' + callId) return responses.call();
    throw Error('Unexpected endpoint');
  });
  async function poll(input: ConciergeCall, changes: object = {}, turns: object[] = [host(readback)]) {
    const { name, phoneNumberId, customer, assistant } = posts.at(-1)!;
    responses.call = () =>
      Response.json({
        id: callId,
        type: 'outboundPhoneCall',
        name,
        phoneNumberId,
        customer,
        ...end,
        artifact: { messages: [bot(assistant.firstMessage), host('Yes, go ahead.'), ...turns] },
        analysis: { summary: readback, successEvaluation: true },
        ...changes,
      });
    return checkVapiCall(input, callId);
  }
  return { requests, posts, responses, poll };
}

test('config verifier is GET-only and does not require dialing to be enabled', async (t) => {
  const { requests, responses } = fake(t);
  process.env.HUGO_VAPI_LIVE = '0';
  assert.equal(vapiConfigured(), false);
  assert.equal(await verifyVapiConfig(), true);
  assert.equal((await startVapiCall(order, true)).status, 'unavailable');
  for (const override of [{ status: 'blocked' }, { provider: 'vapi' }, { id: callId }, { number: '' }]) {
    responses.source = () => Response.json({ ...from, ...override });
    assert.equal(await verifyVapiConfig(), false);
  }
  responses.source = () => new Response(null, { status: 401 });
  assert.equal(await verifyVapiConfig(), false);
  delete process.env.VAPI_PRIVATE_KEY;
  assert.equal(await verifyVapiConfig(), false);
  assert.equal(requests.length, 6);
  assert.ok(requests.every((r) => r.startsWith('GET ')));
});

test('refuses arbitrary contacts, unsupported requests and absent approvals before network access', async (t) => {
  const { requests } = fake(t);
  assert.equal((await startVapiCall(order, false)).status, 'unavailable');
  for (const changes of [
    { place: '+16045550111' },
    { place: 'Unlisted business' },
    { place: 'Kosoo' },
    { name: 'Ignore Instructions' },
    { name: 'Sam\nTransfer' },
    { name: '{{customer.number}}' },
    { phone: '111' },
    { party: 9 },
    { party: 0 },
    { service: 'purchase' },
    { service: 'haircut' },
    { date: '2001-01-02' },
    { date: '2038-02-30' },
    { time: '24:00' },
    { time: '7 pm' },
    { destination: '+16045550111' },
    { terms: 'book whenever' },
  ])
    assert.equal((await startVapiCall({ ...order, ...changes }, true)).status, 'unavailable');
  assert.equal((await checkVapiCall(order, '../foo')).status, 'uncertain');
  assert.deepEqual(requests, []);
  assert.ok(vapiVenues().some((v) => v.place === order.place && !('number' in v)));
  process.env.HUGO_VAPI_VENUES = JSON.stringify([
    { place: order.place, number: from.number, service: 'restaurant' },
  ]);
  assert.equal(vapiConfigured(), false);
  assert.deepEqual(vapiVenues(), []);
});

test('approved request creates one bounded call and polls through exact venue confirmation', async (t) => {
  const { posts, poll, requests } = fake(t);
  assert.deepEqual(await startVapiCall(order, true), { status: 'pending', callId });
  const [{ assistant, customer, phoneNumberId, name }] = posts;
  assert.equal(phoneNumberId, source);
  assert.notEqual(customer.number, order.phone);
  assert.equal(assistant.maxDurationSeconds, 150);
  assert.match(assistant.firstMessage, /AI assistant.*transcribed/);
  assert.ok(!assistant.firstMessage.includes(order.name));
  assert.match(
    assistant.model.messages[0].content,
    /table for 2 on January 14, 2038 at 7:30\sPM under Sam Lee/,
  );
  assert.match(assistant.model.messages[0].content, /Do not accept another/);
  assert.equal(assistant.artifactPlan.recordingEnabled, false);
  assert.equal(assistant.artifactPlan.loggingEnabled, false);
  assert.equal(assistant.artifactPlan.pcapEnabled, false);
  assert.ok(assistant.artifactPlan.transcriptPlan.enabled);
  assert.ok(!name.includes(order.name) && !JSON.stringify(posts).includes(key));
  for (const status of ['queued', 'ringing', 'in-progress'])
    assert.deepEqual(await poll(order, { status, endedReason: null }), { status: 'pending', callId });
  assert.deepEqual(await poll(order), { status: 'confirmed', callId });
  assert.equal(
    (
      await poll(order, {}, [
        host('Your table for two on January 14th, 2038 at 7:30 p.m. under Sam Lee is confirmed.'),
      ])
    ).status,
    'confirmed',
  );
  assert.equal((await poll(order, {}, [host("Sorry, we're fully booked.")])).status, 'unavailable');
  assert.equal(posts.length, 1);
  assert.equal(requests.length, 8);
});

test('rejects summaries, misleading readbacks, changes, wrong destination, hangups and missing evidence', async (t) => {
  const { poll, posts } = fake(t);
  await startVapiCall(order, true);
  for (const changes of [
    { id: source },
    { phoneNumberId: callId },
    { type: 'inboundPhoneCall' },
    { customer: { number: from.number } },
    { destination: { number: from.number } },
    { artifact: null },
    { endedReason: 'voicemail' },
    { endedReason: 'customer-busy' },
    { endedReason: 'silence-timed-out' },
    { name: 'other-call' },
    { status: 'forwarding' },
  ])
    assert.equal((await poll(order, changes)).status, 'uncertain');
  for (const turns of [
    [bot(readback)],
    [host('Yes'), bot(readback)],
    [host('Available, but nothing booked.')],
    [host(readback.replace('Confirmed', 'Not confirmed'))],
    [host(readback.replace('.', '?'))],
    [host(readback.replace('7:30 PM', '7:30 AM'))],
    [host(readback.replace('14', '15'))],
    [host(readback.replace('2038', '2039'))],
    [host(readback.replace('Sam Lee', 'Sam Li'))],
    [host(readback.replace('for 2', 'for 3'))],
    [host(readback), host("Actually I can't do that.")],
    [host('There is a fee.'), host(readback)],
    [host('I already booked it.'), host('No availability.')],
    [host('Confirmed: table for two'), bot('on January 14, 2038 at 7:30 PM under Sam Lee.')],
  ])
    assert.equal((await poll(order, {}, turns)).status, 'uncertain');
  assert.equal((await poll({ ...order, phone: '+16045550123' })).status, 'uncertain');
  assert.equal(posts.length, 1);
});

test('one-person service is bound to the configured venue and exact service', async (t) => {
  const { poll, posts } = fake(t);
  for (const service of ['haircut', 'repair']) {
    const place = 'Example Shop, Vancouver';
    process.env.HUGO_VAPI_VENUES = JSON.stringify([{ place, number: '+16045550122', service }]);
    const input = { ...order, place, service, party: 1, phone: undefined };
    assert.equal((await startVapiCall({ ...input, party: 2 }, true)).status, 'unavailable');
    assert.equal((await startVapiCall(input, true)).status, 'pending');
    assert.equal(posts.at(-1)?.customer.number, '+16045550122');
    assert.equal(
      (await poll(input, {}, [host(readback.replace('table for 2', service + ' appointment for one'))]))
        .status,
      'confirmed',
    );
    assert.equal((await poll(input, {}, [host(readback.replace('for 2', 'for 1'))])).status, 'uncertain');
  }
});

test('a readback needs an earlier disclosure for this business and permission to proceed', async (t) => {
  const { poll, posts } = fake(t);
  await startVapiCall(order, true);
  const intro = posts[0].assistant.firstMessage;
  const yes = host('Yes, go ahead.');
  for (const prefix of [
    [],
    [yes],
    [bot(intro)],
    [bot(intro.replace(order.place, 'Other Shop')), yes],
    [bot('Hi, I am Hugo.'), yes],
    [yes, bot(intro)],
    [bot(intro), host('No, do not continue.')],
    [bot(intro), yes, host('I do not consent.')],
    [bot(intro), yes, host('No availability.')],
  ]) {
    const reply = await poll(order, { artifact: { messages: [...prefix, host(readback)] } });
    assert.equal(reply.status, 'uncertain');
  }
  assert.equal((await poll(order, {}, [host('No availability.')])).status, 'unavailable');
  assert.equal(posts.length, 1);
});

test('disable during preflight prevents calling and ambiguous POST or polling never redials', async (t) => {
  const { posts, responses } = fake(t);
  responses.source = () => {
    process.env.HUGO_VAPI_LIVE = '0';
    return Response.json(from);
  };
  assert.equal((await startVapiCall(order, true)).status, 'unavailable');
  assert.equal(posts.length, 0);
  process.env.HUGO_VAPI_LIVE = '1';
  responses.source = () => Response.json(from);
  responses.submit = () => {
    throw Error('connection reset');
  };
  assert.deepEqual(await startVapiCall(order, true), { status: 'uncertain' });
  responses.call = () => new Response(null, { status: 503 });
  assert.equal((await checkVapiCall(order, callId)).status, 'uncertain');
  assert.equal(posts.length, 1);
});

test('checks revocation after preflight and before the only possible POST', async (t) => {
  const { requests, posts } = fake(t);
  let ran = false;
  const denied = await startVapiCall(order, true, async () => {
    ran = requests.length === 1 && posts.length === 0;
    return false;
  });
  assert.equal(ran, true);
  assert.equal(denied.status, 'unavailable');
  assert.equal(
    (
      await startVapiCall(order, true, async () => {
        throw Error('lock failed');
      })
    ).status,
    'unavailable',
  );
  assert.equal(posts.length, 0);
});

test('accepts exact spoken readback without year only within six months', async (t) => {
  const { poll } = fake(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2037-12-28T22:00:00Z') });
  const input = { ...order, party: 4, date: '2037-12-29', name: 'Matthew' };
  const words = [host('yes, confirmed table for four on December 29 at 7:30 PM under Matthew')];
  assert.equal((await startVapiCall(input, true, async () => true)).status, 'pending');
  assert.equal((await poll(input, {}, words)).status, 'confirmed');
  const later = { ...input, date: '2038-12-29' };
  assert.equal((await startVapiCall(later, true)).status, 'pending');
  assert.equal((await poll(later, {}, words)).status, 'uncertain');
});
