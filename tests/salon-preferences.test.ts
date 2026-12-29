import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { matchBrowserPlan } from '../src/server/concierge-routing';
import { salonStep, type SalonTools } from '../src/server/salon-flow';
import type { Thread } from '../src/server/db';

const original = process.env;
afterEach(() => {
  process.env = original;
});
const shop = {
  id: 'web',
  name: 'North Cuts',
  area: 'Coquitlam',
  timeZone: 'America/Vancouver',
  url: 'https://north.samplefixtures.ca/appointments',
  currency: 'CAD',
  durationMinutes: 30,
};

function start(text: string, staff?: string) {
  process.env = {
    NODE_ENV: 'test',
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
    HUGO_CONCIERGE_VENUES: JSON.stringify([{ ...shop, service: 'haircut', staff }]),
    HUGO_SALON_VENUES: JSON.stringify([
      {
        ...shop,
        id: 'api',
        square: { locationId: 'L', serviceVariationId: 'V', teamMemberId: 'B', noDeposit: true },
      },
    ]),
  };
  const plan = matchBrowserPlan(text);
  assert.ok(plan, text);
  const eligible: string[] = [];
  const blocked = () => assert.fail('No external tool calls');
  const tools: SalonTools = {
    ready: (venue) => {
      eligible.push(venue.id);
      return true;
    },
    book: blocked,
    find: blocked,
    busy: blocked,
    add: blocked,
  };
  const source = { text, id: 'request', senderId: 'guest', at: '2099-01-02T18:00:00.000Z' };
  const result = salonStep(
    {} as Thread,
    source,
    text,
    [],
    'guest',
    shop.timeZone,
    undefined,
    tools,
    undefined,
    plan,
  );
  return { result, eligible };
}

test('a merchant match cannot override a requested branch or a named stylist before discovery', () => {
  for (const [phrase, staff] of [
    ['with Alex at North Cuts in Richmond', 'Alex'],
    ['at North Cuts in Richmond'],
    ['in Richmond at North Cuts'],
    ['at North Cuts, Richmond'],
    ['with Alex at North Cuts'],
    ['at North Cuts with Alex'],
    ['at North Cuts in Coquitlam with Alex', 'Jo'],
    ['at North Cuts by Alex', 'Jo'],
    ['with Alex at North Cuts in Coquitlam', 'Jo'],
  ]) {
    const { result, eligible } = start('book a haircut ' + phrase + ' tomorrow at 3pm', staff);
    assert.deepEqual(eligible, [], phrase);
    assert.ok('text' in result, phrase);
    assert.match(result.text, /link.*\?/i, phrase);
    assert.equal(result.draft, undefined, phrase);
  }
});

test('matching names and branches preserve valid searches, named staff exclude a generic API', () => {
  for (const [phrase, staff] of [
    ['at North Cuts'],
    ['at North Cuts in Coquitlam'],
    ['at North Cuts for me'],
    ['with Alex at North Cuts in Coquitlam', 'Alex'],
    ['at North Cuts, with stylist Alex', 'Alex'],
    ['at North Cuts in Coquitlam with alex', 'Alex'],
  ]) {
    const { result, eligible } = start('book a haircut ' + phrase + ' tomorrow at 3pm', staff);
    assert.ok('search' in result, phrase);
    assert.deepEqual(eligible, staff ? ['web'] : ['api', 'web'], phrase);
  }
});
