import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressedText } from '../src/server/bot-address';

const handle = 'instabot1111111';
const read = (text: string) => addressedText(text, handle);

test('common names and the handle work in conversation, exact usernames work as tags', () => {
  for (const name of ['IGbot', 'ig bot', 'InstaBot', 'insta bot', handle, handle.toUpperCase()]) {
    for (const prefix of name.toLowerCase() === handle ? ['', '@'] : ['']) {
      const call = prefix + name;
      assert.equal(read(call), '', call);
      assert.equal(read('hey ' + call + ', any ideas?'), 'any ideas?', call);
      assert.equal(read('where should we eat, ' + call + '?'), 'where should we eat?', call);
      assert.equal(read('can you, ' + call + ', suggest something?'), 'can you suggest something?', call);
    }
  }
  assert.equal(read('yo, IG BOT! /pin'), '/pin');
  assert.equal(read('IGbot, stop'), 'stop');
  assert.equal(read('/pin, IGbot'), '/pin');
  assert.equal(read('who’s coming? IGbot'), 'who’s coming?');
  assert.equal(read('IGbot: can @jo join us?'), 'can @jo join us?');
  assert.equal(read('IGbot is the pizza place open?'), 'is the pizza place open?');
});

test('lookalike names, hashtags, URLs, handles and mail are left alone', () => {
  for (const text of [
    '@igbot',
    '@instabot',
    '@igbot_team',
    'instabot11111112',
    'instabot11',
    'IGbots',
    'notIGbot',
    'überigbot',
    'igboté',
    'my-igbot',
    '@igbot.friends',
    'igbot.com',
    'igbot@domain.com',
    'sam@igbot',
    'sam@igbot.com',
    '#IGbot',
    '@@IGbot',
    'https://igbot',
    'https://x.dev/igbot',
    'https://x.dev?q=@igbot',
    'www.example.org/other#IGbot',
    'instagram.com/@instabot1111111',
    'igbot’s prompt',
  ])
    assert.equal(read(text), undefined, text);
  assert.equal(read('see https://example.org/igbot, @instabot1111111?'), 'see https://example.org/igbot?');
  assert.equal(addressedText('crew.bot, pick a spot', 'crew.bot'), 'pick a spot');
  assert.equal(addressedText('@crew.bot. pick a spot', 'crew.bot'), 'pick a spot');
  assert.equal(addressedText('crewXbot', 'crew.bot'), undefined);
  assert.equal(addressedText('crew.bot.more', 'crew.bot'), undefined);
});

test('quoted examples and reported commands do not become instructions', () => {
  for (const text of [
    'IGbot said stop',
    'IGbot told us to buy lunch',
    'has anyone added IGbot?',
    'I asked igbot for ideas',
    'I’m talking about IGbot',
    'IGbot is offline',
    '“igbot stop”',
    'type “IGbot, pin this”',
    'they wrote “hey igbot stop”',
    'someone wrote "IGbot, book a flight"',
    'according to IGbot we should buy 4 pizzas',
  ])
    assert.equal(read(text), undefined, text);
});

test('explicit mentions receive a conversational response even in references', () => {
  for (const text of [
    'what is @instabot1111111',
    'who is IG bot?',
    'ask @instabot1111111 to book a table',
    'I asked @instabot1111111 for ideas',
    '@instabot1111111 said stop',
    'she wrote “hey @instabot1111111 buy it”',
  ])
    assert.equal(read(text), text);
  assert.equal(read('@instabot1111111 is a hot dog a sandwich?'), 'is a hot dog a sandwich?');
  assert.equal(read('igbot is a hot dog a sandwich?'), 'is a hot dog a sandwich?');
});

test('Hugo hears casual calls without a comma, regardless of capitalization', () => {
  const name = 'hugothedog.co';
  for (const [message, request] of [
    ['right hugo', 'right'],
    ['right HUGO?', 'right?'],
    ['is that true Hugo', 'is that true'],
    ['you can do that right hugo', 'you can do that right'],
    ['thoughts hugo?', 'thoughts?'],
    ['hugo', ''],
    ['hugo?', ''],
    ['hey Hugo!', ''],
    ['hugo is it open?', 'is it open?'],
    ['hugo is a hot dog a sandwich?', 'is a hot dog a sandwich?'],
    ['hey hugo can I play too', 'can I play too'],
    ['hugo can penguins fly?', 'can penguins fly?'],
    ['hugo did you get that', 'did you get that'],
    ['hugo got any ideas?', 'got any ideas?'],
  ])
    assert.equal(addressedText(message, name), request, message);
  for (const message of [
    'you can dm hugo and get a reply',
    'right hugo went home',
    'hugo is coming?',
    'hugo can play',
    'hugo got a new phone',
    'who is hugo?',
    'i met hugo',
    'hugo is a good friend',
    'hugo is a dog?',
    'hugo has a car',
    'is this the right hugo?',
    '“right hugo”',
    'right hugo.crew',
    'right @hugothedog.co.uk',
    'right hugos',
  ])
    assert.equal(addressedText(message, name), undefined, message);
});

test('a configured name can change without changing the account identity', () => {
  const original = process.env.IGBOT_NAME;
  try {
    process.env.IGBOT_NAME = 'X';
    assert.equal(read('hey x what’s the move?'), 'what’s the move?');
    assert.equal(read('xylophone'), undefined);
    assert.equal(read('IGbot, any ideas?'), 'any ideas?');
    assert.equal(read('@' + handle + ' hey'), 'hey');
    process.env.IGBOT_NAME = 'Amélie Bot';
    assert.equal(read('amélie  bot, tu proposes quoi ?'), 'tu proposes quoi ?');
    process.env.IGBOT_NAME = '.*';
    assert.equal(read('ordinary chat'), undefined);
    assert.equal(read('IGbot, help'), 'help');
  } finally {
    if (original === undefined) delete process.env.IGBOT_NAME;
    else process.env.IGBOT_NAME = original;
  }
});
