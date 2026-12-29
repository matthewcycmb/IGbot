import assert from 'node:assert/strict';
import test from 'node:test';
import { chatVoice } from '../src/server/chat-voice';
import { isServicePrompt, serviceIntent, servicePrompt, serviceRequest } from '../src/server/service-request';
import { bookingHelp } from '../src/server/web-agent';

test('a direct service request asks for the public booking page without asking again for a time', () => {
  for (const text of [
    'Hugo, book me a massage tomorrow afternoon',
    'hey hugo can u schedule a fitness class for Friday at 5?',
    'sign me up for a spin class at 9am',
    'I’d like to book a Pilates class in Burnaby',
    'pls reserve a spot in the yoga class',
    'make me an appointment for a manicure',
    'could you use the browser to book a driving lesson on Tuesday?',
    '@hugothedog.co book me an oil change',
    'help me book a massage here https://studio.ca/book',
  ])
    assert.equal(serviceRequest(text), 'appointment', text);
  const reply = servicePrompt(false);
  assert.match(reply, /public booking link\?/);
  assert.doesNotMatch(reply, /name|phone|number|email|what time|what day|confirmed/i);
});

test('health-related requests have a single neutral prompt with no echoed details', () => {
  for (const text of [
    'Book me a dentist tomorrow at 3',
    'get me a dentist after lunch',
    'schedule a dental appointment for a broken tooth',
    'book a massage therapist at 5 pm',
    'can you book me in with Dr. Lee? https://practice.ca',
    'book a blood test on Monday',
    'I want to book a check-up with my doctor',
    'book a physio session for my back',
    'book an eye exam here https://studio.ca/book',
  ])
    assert.equal(serviceRequest(text), 'sensitive', text);
  const reply = servicePrompt(true);
  assert.match(reply, /just the public booking link\?/);
  assert.match(reply, /keep medical and personal details on their site/i);
  assert.doesNotMatch(reply, /dental|tooth|physio|Lee|https:|name|phone|number|email|confirmed/i);
});

test('this fallback leaves other actions, discussion, recommendations and cancellations alone', () => {
  for (const text of [
    'book me a haircut at 100 Stars tomorrow afternoon',
    'book a barber appointment',
    'book an appointment tomorrow at 3pm',
    'book a table near my dentist',
    'book lunch after my dentist appointment',
    'book a flight for me after my yoga class',
    'book business class to Toronto',
    'book the spa hotel for Friday',
    'book me a taxi to my doctor',
    'join the yoga waitlist',
    'book a ticket for the gym fundraiser',
    'book me in at https://dentist.ca/massage',
    'I already booked a dentist for tomorrow',
    'can I book a massage online?',
    'can you recommend a dentist?',
    'I need a good yoga class nearby',
    'remind me to book a massage',
    'schedule a reminder for my fitness class',
    'don’t book me a massage',
    'cancel my dentist appointment',
    'she said “book a massage”',
    'book a massage if you find one under $50',
  ])
    assert.equal(serviceRequest(text), undefined, text);
});

test('a link can continue either exact prompt after delivery formatting', () => {
  for (const sensitive of [true, false]) {
    const prompt = servicePrompt(sensitive);
    assert.equal(isServicePrompt(chatVoice(prompt)), true);
    assert.equal(isServicePrompt('Someone said ' + prompt), false);
  }
  assert.equal(isServicePrompt(), false);
  assert.equal(isServicePrompt('Can you send the reservation link?'), false);
});

test('only a fixed label from this request can guide service menu matching', () => {
  const link = 'https://studio.samplefixtures.ca/';
  for (const [request, label] of [
    ['hugo book me a tire rotation for my car', 'tire rotation'],
    ['can you reserve a studio rental for Casey?', 'studio rental'],
    ['schedule a piano lesson with Jordan tomorrow at 3pm', 'piano lesson'],
    ['book an escape room for four', 'escape room'],
    ['I want to book a bicycle repair in Vancouver', 'bike repair'],
    ['book a bike tune-up tomorrow', 'bike tune up'],
    ['hugo book me a haircut tomorrow afternoon', 'haircut'],
    ['schedule a hair cut with Alex', 'haircut'],
    ['book a yoga class for Alex', 'yoga class'],
    ['schedule a tyre rotation for next week', 'tire rotation'],
  ]) {
    assert.deepEqual(serviceIntent(request + ' ' + link), { kind: 'appointment', label }, request);
  }
  for (const request of [
    'book a tire rotation and bike repair',
    'book me a haircut or a manicure',
    'book my lesson for Casey',
    'book a haircut at my medical clinic',
    'book a massage with my physiotherapist',
    'book a dental appointment after my piano lesson',
    'book me in at https://north.samplefixtures.ca/haircut',
    'remind me to book my haircut',
    'check when piano lessons are available',
    'book a table before my piano lesson',
    'book a haircut if it is under $30',
    link,
  ])
    assert.equal(serviceIntent(request)?.label, undefined, request);
  assert.deepEqual(serviceIntent('book a haircut at a medical clinic ' + link), { kind: 'sensitive' });
  assert.deepEqual(serviceIntent('schedule a massage therapist ' + link), { kind: 'sensitive' });
  assert.equal(serviceRequest('book a haircut tomorrow'), undefined);
});

test('public handoffs select the matching service locally and never send guest data or a POST', async (t) => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { NODE_ENV: 'test', HUGO_WEB_AGENT: '1', HUGO_WEB_ENABLED: '1' };
  const home = new URL('https://studio.samplefixtures.ca/');
  const menu = ['tire rotation', 'piano lesson', 'studio rental', 'escape room', 'bike repair', 'haircut'];
  const links = menu
    .map((label, i) => '<a href="/services/appointments-' + i + '">Book ' + label + '</a>')
    .join('');
  for (const [i, label] of menu.entries()) {
    const intent = serviceIntent('hugo book me a ' + label + ' for Casey tomorrow at 3pm ' + home.href);
    assert.equal(intent?.label, label);
    const requests: string[] = [];
    const blocked = t.mock.fn(async () => undefined);
    const answer = await bookingHelp(home, {
      service: intent?.label,
      read: async (url, post) => {
        requests.push((post ? 'POST ' : 'GET ') + url.href);
        return url.pathname === '/'
          ? links
          : '<form method="post" action="/booking"><input type="email" required><button>Book</button></form>';
      },
      render: blocked,
      primary: blocked,
      alternate: blocked,
    });
    const destination = home.href + 'services/appointments-' + i;
    assert.deepEqual(requests, ['GET ' + home.href, 'GET ' + destination]);
    assert.equal(blocked.mock.callCount(), 0);
    assert.equal(answer.browserPage, destination);
    assert.match(answer.text, /nothing submitted/i);
    assert.doesNotMatch(answer.text, /Casey|tomorrow|3pm/i);
  }
});
