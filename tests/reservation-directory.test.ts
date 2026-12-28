import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseTable,
  resolveRestaurant,
  emailAllowed,
  venueHandoff,
} from '../src/server/reservation-directory';
import { createActionProvider } from '../src/server/action-provider';

test('only a known reservation branch and city resolve a contact', () => {
  for (const p of [
    'Kosoo, Robson',
    'Kosoo Robson, Vancouver',
    'Kosoo on Robson, Vancouver, BC',
    'Kosoo, Downtown, Vancouver',
    'Kosoo at 1128 Robson St, Vancouver',
  ]) {
    assert.equal(resolveRestaurant(p)?.phone, '+16044288414');
  }
  for (const p of [
    'Kosoo, Richmond',
    'Kosoo, Vancouver, Canada or Toronto',
    'Kosoo at 1148 Robson, Vancouver',
    'Kosoo, Robson, Burnaby',
    'Kosoo, Robson\nBcc: bad',
    'Big Way, Robson',
    'Kosoo,',
    'Kosoo',
    'Kosoo, West End, Toronto',
  ]) {
    assert.equal(resolveRestaurant(p), undefined);
  }
});
test('requests obey Vancouver time, same-day phone rules and 48-hour lead time', () => {
  const now = Date.parse('2027-01-15T02:00:00Z');
  assert(!emailAllowed('Luppolo, Vancouver', '2027-01-14', '20:00', now));
  assert(emailAllowed('Luppolo, Vancouver', '2027-01-15', '17:00', now));
  assert(!emailAllowed('Sun Bo Kong, Vancouver', '2027-01-16', '18:59', now));
  assert(emailAllowed('Sun Bo Kong, Vancouver', '2027-01-16', '19:00', now));
  assert(!emailAllowed('Kosoo, Robson', '2027-01-14', '19:00', now));
  assert(!emailAllowed('Amrut, Vancouver', '2027-02-30', '19:00', now));
  assert.match(
    venueHandoff("Johnny's on Oak, Vancouver · 4 people · 2090-05-03 at 19:00")!.text,
    /604-732-3777/,
  );
});
test('one explicit delegated choice preserves the request and respects its location', () => {
  for (const [food, name] of [
    ['Korean', 'Kosoo Robson'],
    ['Indian', 'Amrut Kitchen & Bar'],
    ['vegetarian', 'Sun Bo Kong'],
  ]) {
    const picked = chooseTable(
      'Pick a ' + food + ' spot in Vancouver and book a table for 4 next Friday at 7pm.',
    );
    assert.equal(picked?.venue.name, name);
    assert.equal(picked?.request, 'Book a table at ' + name + ' in Vancouver for 4 next Friday at 7pm.');
  }
  for (const ask of [
    'Pick a Korean spot in Richmond and book a table for 4',
    'Pick a vegetarian place in Robson and book a table this Friday',
    'Find a Korean place in Vancouver and reserve a table for 4 with no meat',
    'Pick a Korean spot in Vancouver and book a table for 4 under $20',
    'What should we eat in Vancouver?',
    'Choose an Indian restaurant in Vancouver and reserve a table for 4 at Vij’s',
  ])
    assert.equal(chooseTable(ask), undefined, ask);
});
test('one approved channel wins and never silently changes after approval', async (t) => {
  const env = process.env;
  process.env = {
    NODE_ENV: 'test',
    APP_SECRET: 'x'.repeat(32),
    COMPOSIO_API_KEY: 'fake',
    IGBOT_COMPOSIO_USER_ID: 'test',
    IGBOT_GMAIL_ACCOUNT_ID: 'ca_test',
    IGBOT_TABLE_EMAIL: '1',
    IGBOT_PHONE_LIVE: '1',
    CALLFORME_KEY: 'cfm_test',
    IGBOT_PHONE_DINER: JSON.stringify({ name: 'Test', phone: '+16045550111' }),
  };
  t.after(() => {
    process.env = env;
  });
  const suffix = ' · 3 people · 2090-05-03 at 19:00';
  for (const name of ['Kosoo Robson', 'Sun Bo Kong', 'Amrut Kitchen & Bar', 'Luppolo Brewing Co']) {
    const request = name + ', Vancouver' + suffix;
    const api = createActionProvider('restaurant', request)!;
    assert.equal(api.channel, 'venue-email');
    const quote = await api.quote({ id: 'sample', kind: 'restaurant', request });
    assert.equal(quote.provider, 'venue-email');
    assert(quote.summary.includes(resolveRestaurant(name + ', Vancouver')!.email!));
  }
  assert.equal(createActionProvider('restaurant', "Johnny's on Oak, Vancouver" + suffix)?.channel, 'phone');
  assert.equal(
    createActionProvider('restaurant', 'Kosoo, Vancouver' + suffix + ' · outdoor only'),
    undefined,
  );
  delete process.env.IGBOT_TABLE_EMAIL;
  assert.equal(createActionProvider('restaurant', 'Kosoo, Robson' + suffix, 'venue-email'), undefined);
  assert.equal(createActionProvider('restaurant', 'Kosoo, Robson' + suffix)?.channel, 'phone');
});
