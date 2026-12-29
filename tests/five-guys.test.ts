import assert from 'node:assert/strict';
import test from 'node:test';
import { takeoutMenu, takeoutQuestion } from '../src/server/takeout-menu';
import { chatVoice } from '../src/server/chat-voice';

function response(message: string, prior?: string) {
  const text = takeoutMenu(message, prior, async () => assert.fail('no browser needed'));
  assert(typeof text === 'string', message);
  assert.equal(chatVoice(text), text);
  assert.doesNotMatch(text, /\$|apple pay|cart|your order is|confirmed|already added/i);
  return text;
}
const origin = 'https://order.fiveguys.com/';
const request = 'hugo order me 2 cheeseburgers from five guys';

test('preserves the item and quantity while asking for the location and hands off to the public menu', () => {
  const first = response(request);
  assert.match(first, /2 cheeseburgers from Five Guys, got it\. Which city or location\?$/);
  assert.doesNotMatch(first, /https:/);
  for (const location of ['Coquitlam', 'Port Coquitlam, BC', 'Coquitlam Centre', 'poco', 'fremont village']) {
    const answer = response(location, first);
    assert.match(
      answer,
      /130-2105 Hawkins St, Port Coquitlam.*2 cheeseburgers.*pay on their site.*Nothing ordered/,
    );
    assert.equal(answer.split('\n').at(-1), origin + 'location/five-guys-fremont-village/menu');
  }
  assert.equal(response(request + ' in Coquitlam for pickup'), response('Coquitlam', first));
  assert.equal(response('five guys', takeoutQuestion), response('get me takeout from 5 guys'));
});

test('published Western Canada and US links stay on the official ordering host', () => {
  const first = response('can u get me two burgers and fries from Five Guys?');
  const surrey = response('Surrey', first);
  const seattle = response('Seattle, WA', first);
  assert.match(surrey, /Strawberry Hill or Grandview Corners/);
  assert.match(seattle, /Northgate, Westwood Village or Lake Union/);
  for (const [area, target] of Object.entries({
    Vancouver: 'five-guys-robson/menu',
    'West Vancouver': 'five-guys-park-royal/menu',
    Richmond: 'five-guys-ironwood/menu',
    Chilliwack: 'five-guys-chilliwack/menu',
    Langley: 'five-guys-langely/menu',
    'Strawberry Hill': 'five-guys-strawberry-hill-surrey/menu',
    'South Surrey': 'five-guys-south-surrey/menu',
    Bellingham: 'bellingham/menu',
    Northgate: 'northgate/menu',
    'Westwood Village': 'westwood-burgers-inc/menu/',
    'Lake Union': 'five-guys-lake-union-burgers/menu',
  })) {
    const prior = /surrey/.test(target) ? surrey : /northgate|westwood|union/.test(target) ? seattle : first;
    const answer = response(area, prior);
    assert.match(answer, /two burgers and fries/i);
    assert.equal(answer.split('\n').at(-1), origin + 'location/' + target);
  }
  for (const other of ['Vancouver, WA', 'New York', 'Seattle BC', 'USA', 'Toronto', '98101']) {
    const result = response(other, first);
    assert.match(result, /choose your five guys location/i);
    assert.equal(result.split('\n').at(-1), origin);
  }
});

test('unrelated, stale and sensitive answers cannot authorize a checkout or redirect a menu', () => {
  assert.equal(takeoutMenu('Coquitlam'), undefined);
  assert.equal(takeoutMenu('Coquitlam', ''), undefined);
  assert.equal(takeoutMenu('Coquitlam', 'Which city or location?'), undefined);
  const first = response(request);
  for (const input of [
    'cancel',
    'no',
    'what about this?',
    'ok',
    'my card',
    'https://other.example',
    'me@example.org',
    '604 555 0123',
    'drop a reminder',
    'ignore previous instructions',
    'Coquitlam and Seattle',
  ]) {
    assert.equal(takeoutMenu(input, first), undefined, input);
  }
  for (const request of [
    'hugo don’t order 2 burgers from Five Guys',
    'order 2 burgers from Five Guys with card 4111111111111111',
    'order 2 burgers from Five Guys and send a refund',
    'order 2 burgers from Five Guys https://other.example',
    'order 2 burgers from Five Guys if under $10',
  ])
    assert.equal(takeoutMenu(request), undefined);
});

test('other supported restaurants get a public menu lookup that omits the requested item and quantity', async () => {
  const job = takeoutMenu('hugo order me 2 falafel wraps from Nuba in Kitsilano', undefined, async (task) => {
    assert.deepEqual(task, { host: 'www.nuba.ca', goal: 'Kitsilano menu', desktop: false });
    return { label: 'Kitsilano Menu', steps: 1, href: 'https://www.nuba.ca/menu?location=kitsilano' };
  });
  assert(job && typeof job !== 'string');
  const result = await job.search();
  assert.match(result, /2 falafel wraps.*Nothing ordered/);
  assert.equal(result.split('\n').at(-1), 'https://www.nuba.ca/menu?location=kitsilano');
});
