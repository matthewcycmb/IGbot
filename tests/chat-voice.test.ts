import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatVoice } from '../src/server/chat-voice';

test('every reply path starts each sentence in sentence case, including voice transcripts and nudges', () => {
  const before =
    '🍕 i’d split two pizzas. one veggie, one pepperoni! who’s picking them up?\n“meet at 7?” works for me.';
  const after =
    '🍕 I’d split two pizzas. One veggie, one pepperoni! Who’s picking them up?\n“Meet at 7?” Works for me.';
  for (const kind of ['chat', 'update', 'venue'] as const) {
    assert.equal(chatVoice(before, kind), after);
    assert.equal(chatVoice(after, kind), after);
  }
});

test('case and punctuation use Unicode letters and leave uncased writing intact', () => {
  assert.equal(
    chatVoice('¿qué tal? ¡vámonos! ça marche… déjà là?'),
    '¿Qué tal? ¡Vámonos! Ça marche… Déjà là?',
  );
  assert.equal(chatVoice('dinner?🍕i’d get pizza!who’s in?'), 'Dinner?🍕I’d get pizza!Who’s in?');
  assert.equal(chatVoice('вкусно! поедим? 好的。vamos！oui'), 'Вкусно! Поедим? 好的。Vamos！Oui');
  assert.equal(
    chatVoice('• tacos\n• dumplings\n\n1. choose a place\n2. order'),
    '• Tacos\n• Dumplings\n\n1. Choose a place\n2. Order',
  );
});

test('abbreviations, decimal prices and clock times do not split a sentence mid-thought', () => {
  assert.equal(
    chatVoice('e.g. $15.50 each at 7 p.m. on Friday. bring cash. meet Dr. Lee at 6 p.m. she has tickets.'),
    'E.g. $15.50 each at 7 p.m. on Friday. Bring cash. Meet Dr. Lee at 6 p.m. She has tickets.',
  );
});

test('signed links, code, handles and exact commands survive both formatting passes', () => {
  const link = 'https://example.org/friday/path?Case=AbCd&Ref=aB#section';
  const address = 'case.Sensitive+friday@example.org';
  const before =
    '@someone.friday has the link. reply to the message with /pin. only ' +
    address +
    ' can see `friday.id`. try iMessage.\n' +
    link;
  const expected =
    '@someone.friday has the link. Reply to the message with /pin. Only ' +
    address +
    ' can see `friday.id`. Try iMessage.\n' +
    link;
  assert.equal(chatVoice(before, 'update'), expected);
  assert.equal(chatVoice(expected), expected);
  assert.equal(
    chatVoice('iPhone or eBay? iMessage works. @igbot is here.'),
    'iPhone or eBay? iMessage works. @igbot is here.',
  );
});

test('a replacement period, quoted question and multi-line recommendation each start a sentence', () => {
  const before =
    'try the spicy tuna roll\u2014it feeds two. “too spicy?” get the avocado roll.\nhttps://sample.example/Mixed\n\nnext choice?! ramen';
  const expected =
    'Try the spicy tuna roll. It feeds two. “Too spicy?” Get the avocado roll.\nhttps://sample.example/Mixed\n\nNext choice?! Ramen';
  assert.equal(chatVoice(before, 'venue'), expected);
  assert.equal(chatVoice(expected), expected);
  assert.doesNotMatch(chatVoice(before), /\u2014/);
});
