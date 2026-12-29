import assert from 'node:assert/strict';
import test from 'node:test';
import { chatVoice } from '../src/server/chat-voice';
import { isServicePrompt, servicePrompt, serviceRequest } from '../src/server/service-request';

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
