import assert from 'node:assert/strict';
import test from 'node:test';
import { haircutRequest, parseSalonTurn } from '../src/server/salon-language';

// Monday evening in Vancouver, Tuesday in UTC. The service clock matters.
const now = '2026-12-29T02:00:00Z';
const zone = 'America/Vancouver';
const window = { from: '2026-12-29T19:00:00.000Z', until: '2026-12-30T00:00:00.000Z' };
function reply(text: string, expect?: 'area' | 'preference' | 'contact' | 'confirm') {
  return parseSalonTurn(text, now, zone, expect ? { expect, window } : {});
}

test('the haircut route requires a direct request for one booking', () => {
  for (const s of [
    'hugo book me a haircut tomorrow afternoon',
    'Hey Hugo, can you schedule a hair cut?',
    '@hugothedog.co pls reserve a barber appointment for Friday',
    'Could u book me in for a haircut tmrw?',
    'make me an appointment with a barber',
    "I'd like to book my haircut",
  ])
    assert(haircutRequest(s), s);
  for (const s of [
    'remind me to book a haircut',
    "don't book me a haircut",
    'I already booked my haircut',
    'how do I book a haircut?',
    'can I book a haircut?',
    'schedule a reminder for a haircut',
    'book me a haircut here https://example.org/booking',
    'book a haircut via salon.example.org',
    'book a haircut then book a haircut for him too',
    'book a haircut for two',
    'book a haircut and a massage tomorrow afternoon',
    'book a table after my haircut',
    'book a taxi to my barber',
    'book a haircut for my dog',
    'can you recommend a barber?',
    'cancel my haircut',
    'book tomorrow',
    'unsubscribe',
  ])
    assert(!haircutRequest(s), s);
});

test('only a direct yes to a quoted offer can release saved booking details', () => {
  for (const text of ['yea', 'YES!', 'yup', 'Hugo, book it', 'works for me', 'yeah sounds good']) {
    assert.deepEqual(reply(text, 'confirm'), { confirm: true }, text);
    for (const expect of ['area', 'preference', 'contact'] as const)
      assert(!reply(text, expect).confirm, text);
  }
  for (const text of [
    'yes?',
    'yea but later',
    'yes if it’s $25',
    'yes, wait',
    'she said yes',
    'yea, use a different number',
    'yes and book another',
    'yes, 4pm instead',
    'not yet',
    'change it to yes',
    '👍',
  ])
    assert(!reply(text, 'confirm').confirm, text);
  assert.deepEqual(reply("yea, don't add it to my calendar", 'confirm'), {
    confirm: true,
    addCalendar: false,
  });
  assert.deepEqual(reply('yes and add it to my calendar', 'confirm'), { confirm: true, addCalendar: true });
  for (const text of ['nah thanks', 'no thanks', 'maybe later', 'nope', 'cancel'])
    assert.deepEqual(reply(text, 'confirm'), { cancel: true }, text);
});

test('booking dialog distinguishes a shop, a neighbourhood, and a contact', () => {
  assert.deepEqual(reply('book me a haircut tomorrow afternoon at 100 Stars'), {
    window,
    barber: '100 Stars',
  });
  assert.deepEqual(reply('book me a haircut at 100 Stars in Coquitlam tomorrow afternoon'), {
    window,
    barber: '100 Stars',
    area: 'Coquitlam',
  });
  assert.deepEqual(reply('100 stars', 'preference'), { barber: '100 Stars' });
  assert.deepEqual(reply('hugo book me a haircut tomorrow afternoon'), { window });
  assert.deepEqual(reply('somewhere nearby', 'preference'), { nearby: true });
  assert.deepEqual(reply('near me please', 'preference'), { nearby: true });
  assert.deepEqual(reply('no specific barber', 'preference'), { nearby: true });
  assert.deepEqual(reply('I prefer Jared', 'preference'), { barber: 'Jared' });
  assert.deepEqual(reply('in Coquitlam', 'area'), { area: 'Coquitlam' });
  assert.deepEqual(reply('near Coquitlam Centre', 'preference'), { area: 'Coquitlam Centre' });
  assert.deepEqual(reply('Kitsilano', 'preference'), { area: 'Kitsilano' });
  assert.deepEqual(reply('South Surrey', 'area'), { area: 'South Surrey' });
  assert.deepEqual(reply("Ben's Cuts", 'preference'), { barber: "Ben's Cuts" });
  assert.deepEqual(reply('book me a haircut with Ben in Kits tomorrow afternoon'), {
    window,
    barber: 'Ben',
    area: 'Kitsilano',
  });
  assert.deepEqual(reply('book me a haircut tomorrow afternoon at Joe’s Cuts'), {
    window,
    barber: "Joe's Cuts",
  });
  assert.deepEqual(reply('book me in for a haircut tmr afternoon near Burnaby'), { window, area: 'Burnaby' });
  for (const s of ['my home address', '6045550123', '123 Main St', 'yes', 'book it', 'hugo u there?']) {
    const turn = reply(s, 'area');
    assert(!turn.barber && !turn.area && !turn.name && !turn.phone, s);
  }
});

test('window boundaries are local and exclusive, including date and time corrections', () => {
  assert.deepEqual(reply('tomorrow at 3pm').window, {
    from: '2026-12-29T22:00:00.000Z',
    until: '2026-12-29T22:01:00.000Z',
  });
  assert.deepEqual(reply('tomorrow afternoon at 3'), reply('tomorrow at 3pm'));
  assert.deepEqual(reply('tomorrow at 3 in the afternoon'), reply('tomorrow at 3pm'));
  assert.deepEqual(reply('tomorrow in the afternoon'), { window });
  assert.deepEqual(reply('Friday morning').window, {
    from: '2027-01-01T15:00:00.000Z',
    until: '2027-01-01T19:00:00.000Z',
  });
  assert.deepEqual(reply('tonight').window, {
    from: '2026-12-29T02:00:00.000Z',
    until: '2026-12-29T04:00:00.000Z',
  });
  assert.deepEqual(reply('tomorrow between 2 and 4pm').window, {
    from: '2026-12-29T21:00:00.000Z',
    until: '2026-12-29T23:00:00.000Z',
  });
  assert.deepEqual(reply('actually make it friday instead', 'contact'), reply('Friday'));
  assert.deepEqual(reply('actually make it friday instead', 'preference'), reply('Friday'));
  assert.deepEqual(reply('4:30pm instead', 'contact'), reply('tomorrow at 4:30pm'));
  assert.deepEqual(reply('morning', 'contact'), reply('tomorrow morning'));
  assert.deepEqual(reply('after 2pm', 'contact'), reply('tomorrow after 2pm'));
  assert.deepEqual(reply('before 4pm', 'contact'), reply('tomorrow before 4pm'));
  assert.deepEqual(reply('actually in Port Moody instead', 'contact'), { area: 'Port Moody' });
});

test('a missing date, stale time, alternatives or unsupported timezone needs clarification', () => {
  for (const s of [
    'yesterday',
    'today at 3pm',
    'this morning',
    '3pm',
    'tomorrow at 3',
    'tomorrow at 25:00',
    'tomorrow at half past three',
    'tomorrow or Friday',
    'next week',
    'tomorrow afternoon or evening',
    'Friday at 3pm EST',
    'Friday at 4pm and 5pm',
    'Friday 3pm to Saturday 4pm',
  ]) {
    assert.deepEqual(reply(s), { timeIssue: true }, s);
  }
  // Local clocks can skip or repeat an hour. Ambiguous instants never book.
  for (const [at, s] of [
    ['2027-03-13T12:00Z', 'tomorrow at 2:30am'],
    ['2027-11-06T12:00Z', 'tomorrow at 1:30am'],
  ]) {
    assert.deepEqual(parseSalonTurn(s, at, 'America/New_York'), { timeIssue: true });
  }
});

test('ask for contact only at the contact step and reuse form normalization', () => {
  for (const s of [
    'Casey Li, 604-555-0123',
    'Casey Li 6045550123',
    'yes, Casey Li 6045550123',
    'phone: (604) 555-0123, name: Casey Li',
    'my name is Casey Li and my number is 604 555 0123',
  ]) {
    assert.deepEqual(reply(s, 'contact'), { name: 'Casey Li', phone: '+16045550123' }, s);
    assert.equal(reply(s, 'area').phone, undefined);
  }
  assert.deepEqual(reply('Renée Li', 'contact'), { name: 'Renée Li' });
  assert.deepEqual(reply('+44 7700 900123', 'contact'), { phone: '+447700900123' });
  for (const s of [
    'yes',
    'book it',
    'go ahead',
    'how much?',
    'what’s the price',
    'is there another slot',
    'try someone else',
    'wait',
    'hugo u there?',
    '6045550123 or 6045550133',
    'my password is secret',
  ]) {
    assert.deepEqual(reply(s, 'contact'), {}, s);
  }
});

test('a pause or correction cannot complete a partially filled booking', () => {
  const name = 'Casey Vale';
  const phone = '+16045550123';
  assert.deepEqual(reply('Casey Vale, 6045550123', 'contact'), { name, phone });
  assert.deepEqual(reply(name, 'contact'), { name });
  assert.deepEqual(reply('604-555-0123', 'contact'), { phone });
  for (const phrase of [
    'actually not now',
    'hold off',
    'hold on',
    'pause',
    'friday',
    'actually make it friday instead',
    'next week',
    'I changed my mind',
    'another slot',
    'somewhere else',
  ]) {
    for (const text of [
      phrase,
      phrase + ', 6045550123',
      phrase + ' 6045550123',
      '6045550123, ' + phrase,
      name + ', ' + phrase,
    ]) {
      const turn = reply(text, 'contact');
      assert(!turn.name && !turn.phone, text);
    }
  }
});

test('calendar checks and writes are separate explicit requests and cancellation wins', () => {
  assert.deepEqual(reply('book me a haircut tomorrow afternoon and check my calendar first'), {
    window,
    checkCalendar: true,
  });
  assert.deepEqual(reply('also add it to my Google Calendar', 'contact'), { addCalendar: true });
  assert.deepEqual(reply('check my calendar and add it to my calendar'), {
    checkCalendar: true,
    addCalendar: true,
  });
  assert.deepEqual(reply('Casey Li 6045550123 and put it on my calendar', 'contact'), {
    name: 'Casey Li',
    phone: '+16045550123',
    addCalendar: true,
  });
  assert.deepEqual(reply("don't add it to my calendar"), { addCalendar: false });
  assert.deepEqual(reply("don't cancel"), {});
  assert.deepEqual(reply('can I cancel later?'), {});
  for (const s of [
    'actually cancel it',
    'nvm',
    'stop',
    "don't book it",
    'forget it, 604-555-0123',
    'cancel and add it to my calendar',
  ]) {
    assert.deepEqual(reply(s, 'contact'), { cancel: true }, s);
  }
});
