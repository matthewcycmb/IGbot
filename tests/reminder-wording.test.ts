import assert from 'node:assert/strict';
import test from 'node:test';
import { parseChatReminder } from '../src/server/chat-reminder-request';
import { reminderWording } from '../src/server/chat-reminders';

function wording(body: string) {
  const req = parseChatReminder('remind ' + body, '2026-12-28T12:28:00Z', 'UTC', true);
  assert(req?.kind === 'schedule', body);
  return reminderWording(req);
}

test('personal reminders reflect the speaker while keeping the intended action or topic', () => {
  for (const [task, detail, due] of [
    ['to do my bio test', 'to do your bio test', 'do your bio test'],
    ['about my appointment', 'about your appointment', 'your appointment'],
    ['my flight', 'about your flight', 'your flight'],
    ['to give myself a break', 'to give yourself a break', 'give yourself a break'],
    ['not to forget my ID', 'not to forget your ID', 'not to forget your ID'],
    ['that I am on call', 'that you are on call', 'you are on call'],
    ['I have my lab', 'that you have your lab', 'you have your lab'],
    ['that I need to call my dad', 'to call your dad', 'call your dad'],
    ['to check if I’ve packed mine', 'to check if you’ve packed yours', 'check if you’ve packed yours'],
    ['to call my mom when I’m done', 'to call your mom when you’re done', 'call your mom when you’re done'],
  ]) {
    assert.deepEqual(wording('me in 5 mins ' + task), { detail: ' ' + detail, due, quote: false }, task);
  }
});

test('preserve literal speech, proper names and identifiers while changing the surrounding instruction', () => {
  for (const [task, expected] of [
    ['meet my sister at My Thai', 'meet your sister at My Thai'],
    ['tell my dad “I’m on my way”', 'tell your dad “I’m on my way”'],
    ['say "I have my keys" to my mom', 'say "I have my keys" to your mom'],
    ["tell my sister 'I love my team'", "tell your sister 'I love my team'"],
    ['check my US visa', 'check your US visa'],
    ['update my `my.notes` file', 'update your `my.notes` file'],
    ['take my tour of the gold mine', 'take your tour of the gold mine'],
  ]) {
    const result = wording('me in 5 mins to ' + task);
    assert.equal(result.detail, ' to ' + expected, task);
    assert.equal(result.due, expected, task);
  }
});

test('group acknowledgements and due messages address different listeners', () => {
  assert.deepEqual(wording('us in 5 mins to get our tickets'), {
    detail: ' to get their tickets',
    due: 'get your tickets',
    quote: false,
  });
  assert.deepEqual(wording('Ava in 5 mins to call me'), {
    detail: ' to call you',
    due: 'They asked you to call them.',
    quote: true,
  });
  assert.deepEqual(wording('Ava in 5 mins to say “call me”'), {
    detail: ' to say “call me”',
    due: 'say “call me”',
    quote: false,
  });
});
