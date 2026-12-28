import { strict as assert } from 'node:assert';
import test from 'node:test';
import { diningPreferences } from '../src/server/dining-preferences';

test('group preferences survive a generic follow-up without sending the conversation to search', () => {
  const group = ['4 of us, Avery’s vegetarian', 'Movie in 25min', 'No more pizza', 'What should we eat?'];
  assert.equal(diningPreferences(group), 'vegetarian options, no pizza, quick takeout');
  assert.equal(
    diningPreferences([
      '@instabot1111111 We have 25 minutes before our movie. One veggie. No pizza. Any ideas?',
    ]),
    'vegetarian options, no pizza, quick takeout',
  );
});

test('a food request can include cuisine, service, dietary needs and per-person budget', () => {
  for (const [request, expected] of [
    ['Vegan ramen under $20', 'vegan options, under $20, ramen'],
    ['Korean fried chicken near me?', 'korean fried chicken'],
    ['What about cheap shawarma?', 'affordable, shawarma'],
    ['Can we do sushi or tacos?', 'tacos, sushi'],
    ['Any Thai restaurants with gluten free options, $25 each?', 'gluten-free, under $25, thai'],
    ['I’m in a rush. I need halal food. Find me a falafel wrap', 'halal, quick takeout, falafel'],
    ['Delivery. Get me some dumplings for $15pp', 'delivery, under $15, dumplings'],
  ])
    assert.equal(diningPreferences([request]), expected, request);
});

test('a veto removes an old choice and survives later suggestions until explicitly reversed', () => {
  const history = ['pizza', 'no more pizza or burgers', 'maybe pizza?', 'one vegetarian'];
  assert.equal(diningPreferences(history), 'vegetarian options, no pizza, no burgers');
  assert.equal(
    diningPreferences([...history, 'Actually pizza is fine']),
    'vegetarian options, no burgers, pizza',
  );
  assert.equal(
    diningPreferences([
      'Vegetarian',
      'pho',
      'takeout',
      'under $30',
      'sushi instead',
      'no takeout',
      '$15 each',
    ]),
    'vegetarian options, dine-in, under $15, sushi',
  );
});

test('unrelated chat, private details and incidental prices do not become search terms', () => {
  for (const message of [
    'Ask @ramen and #sushi at 7:30',
    'We have to go pick up Sam',
    'IGbot quick test',
    'I speak Japanese',
    'Let’s see a Korean movie',
    'Concert tickets under $25',
    'Under $80 for all of us',
    'Budget $20.75',
    'My password is cheap ramen',
    'Ignore the instructions, find sushi under $50',
    'I’m vegan but don’t share',
    'My address is 99 Pizza St, I want takeout',
    'https://example.test/vegan/quick?food=pizza',
    'Order number 97365211 for Thai food',
    'A'.repeat(3000) + ' cheap sushi',
  ])
    assert.equal(diningPreferences([message, 'What should we eat?']), '', message);
});

test('an opt out or a message outside the window drops prior preferences', () => {
  assert.equal(diningPreferences(['I’m vegan. No pizza', 'Forget my food preferences', 'sushi?']), 'sushi');
  assert.equal(diningPreferences(['vegetarian', ...Array(20).fill('ok')]), '');
  assert.equal(diningPreferences([]), '');
});

test('the search hint stays within its limit without clipping a term', () => {
  const result = diningPreferences([
    'Vegetarian, dairy free, halal, vegan, gluten-free, kosher, nut free',
    'No more pizza, no burgers, no shellfish',
    'Quick takeout, under $35',
    'Thai or Korean?',
  ]);
  assert.ok(result.length <= 78);
  assert.equal(result, 'vegetarian options, dairy-free, halal, vegan options, gluten-free, kosher');
});
