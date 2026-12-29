import assert from 'node:assert/strict';
import test from 'node:test';
import { namedAgent } from '../src/server/agent-policy';
import { guestRequestURL } from '../src/server/guest-discovery';
import { chatVoice } from '../src/server/chat-voice';
import { isServicePrompt } from '../src/server/service-request';
import { serviceIntake, serviceLink, validServiceIntake } from '../src/server/service-intake';

const now = '2026-11-01T06:59:50.000Z';
const zone = 'America/Vancouver';
const page = 'https://studio.samplefixtures.ca/visits/services';
const cal = 'https://cal.com/studio/yoga';

test('a single service and optional time can continue on a clean public link', () => {
  for (const [message, service, when] of [
    ['book me a massage tomorrow afternoon', 'massage', 'tomorrow afternoon'],
    ['can u pls reserve a yoga class on Friday at 7pm?', 'yoga class', 'on friday at 7pm'],
    ['schedule an oil change', 'oil change', ''],
    ['Hey Hugo, could you please book a guitar lesson?', 'guitar lesson', ''],
  ]) {
    const answer = serviceIntake(message, now, zone);
    assert(answer, message);
    const { draft, text } = answer;
    assert.equal(chatVoice(text), text);
    assert(!isServicePrompt(text));
    assert.match(text, /ask before booking/i);
    assert.deepEqual(draft, { kind: 'service-intake', question: text, service, when, requestedAt: now });
    assert(validServiceIntake(draft));
    const next = serviceLink(page, draft);
    assert.equal(next?.instruction, ['book', service, when, page].filter(Boolean).join(' '));
    assert.equal(guestRequestURL(next!.instruction), page);
    assert.equal(serviceLink(cal, draft)?.url, cal);
  }
});

test('intake cannot strip private, uncertain, medical or unsupported constraints', () => {
  for (const message of [
    'what time could you book a massage?',
    'book me a massage if possible',
    'book me a massage and a manicure',
    'book a massage therapist tomorrow',
    'book me a massage for a sore back',
    'book me a massage at Oak Studio',
    'book me a massage under $50',
    'book me a massage tomorrow with Alex',
    'book me a massage or a facial',
    'book us a massage',
    'book me a massage tomorrow, 6045550123',
    'book me a massage tomorrow, guest@example.org',
    'book me a massage ' + page,
    'book me a haircut tomorrow',
    'cancel my yoga class',
  ])
    assert(!serviceIntake(message, now, zone), message);
});

test('a reply cannot change the instruction, deliver, or provide a private link', () => {
  const { draft } = serviceIntake('book a massage tomorrow', now, zone)!;
  for (const reply of [
    'yes',
    'cancel',
    'yes ' + page,
    page + ' ' + cal,
    'book a massage on Friday ' + page,
    'https://studio.samplefixtures.ca/login',
    page + '?foo=1',
    page + '#fragment',
    page.replace('https:', 'http:'),
    'https://localhost/appointments',
    'https://cal.com/booking/change',
  ])
    assert(!serviceLink(reply, draft), reply);
  assert(!serviceLink(page, { ...draft, service: 'medical appointment' }));
  assert(!validServiceIntake(Object.assign({ approval: 'yes' }, draft)));
  assert(!validServiceIntake(Object.assign({ delivery: {} }, draft)));
});

test('polite commands still require a matching, unambiguous approved site and service', (t) => {
  const prior = process.env.HUGO_AGENT_SITES;
  t.after(() => {
    if (prior === undefined) delete process.env.HUGO_AGENT_SITES;
    else process.env.HUGO_AGENT_SITES = prior;
  });
  const site = {
    name: 'Oak Studio',
    url: page,
    prefix: '/visits/',
    service: 'massage',
    area: 'Coquitlam',
    timeZone: zone,
    currency: 'CAD',
    durationMinutes: 30,
  };
  process.env.HUGO_AGENT_SITES = JSON.stringify([site]);
  const request = 'book a massage at Oak Studio tomorrow';
  for (const prefix of ['please ', 'hey hugo, could u pls ', 'can you ', 'Hugo would you ']) {
    const target = namedAgent(prefix + request + '?');
    assert.equal(target?.url, page, prefix);
    assert.equal(guestRequestURL(target!.instruction), page);
  }
  for (const extra of [' if free', ' or another place', ' unless it costs money', ' ' + page])
    assert(!namedAgent('can you ' + request + extra));
  process.env.HUGO_AGENT_SITES = JSON.stringify([site, { ...site, area: 'Burnaby', url: page + '-2' }]);
  assert(!namedAgent('can you ' + request));
  assert.equal(namedAgent('can you book a massage at Oak Studio in Coquitlam tomorrow')?.url, page);
});
