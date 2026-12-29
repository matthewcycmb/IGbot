import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answerFields,
  missingFields,
  correction,
  formPrompt,
  formSummary,
  missingField,
  partyCount,
  seedFields,
  validSlot,
  wasMobileNotice,
  type FormDraft,
} from '../src/server/form-fields';

// Monday in UTC, still Sunday at the venue. No live clock, user profile or site.
const now = '2027-01-04T05:30:00Z';
function draft(fields: FormDraft['fields'] = ['date', 'time']): FormDraft {
  return {
    spec: {
      label: 'Cafe',
      url: 'https://cafe.example/form',
      timeZone: 'America/Los_Angeles',
      button: 'Reserve',
    },
    fingerprint: 'fixture',
    fields,
    values: {},
  };
}

test('a waitlist asks only for missing details and keeps contact values out of the receipt', () => {
  const d = draft(['email', 'phone', 'name']);
  d.spec.button = 'Join waitlist';
  seedFields(d, 'join the Cafe waitlist for two tomorrow at 3pm', now);
  assert.deepEqual(d.values, {});
  assert.equal(missingField(d), 'email');
  assert.match(formPrompt(d), /waitlist.*email/i);
  assert.match(formPrompt(d), /send the request to cafe\.example once I have all the details/i);
  assert.match(formPrompt(d), /email, phone number and name/i);
  assert.equal(answerFields(d, 'my email is guest+test@example.org.', now), true);
  assert.equal(missingField(d), 'phone');
  assert.match(formPrompt(d), /phone number and name/i);
  assert.doesNotMatch(formPrompt(d), /email/i);
  assert.equal(answerFields(d, 'my number is (415) 555-0100', now), true);
  assert.equal(missingField(d), 'name');
  assert.match(formPrompt(d), /name/i);
  assert.equal(answerFields(d, 'my name is Renée Li', now), true);
  assert.deepEqual(d.values, { email: 'guest+test@example.org', phone: '+14155550100', name: 'Renée Li' });
  assert.equal(missingField(d), undefined);
  assert.equal(formSummary(d), 'You’re on the waitlist at Cafe.');
  assert.throws(() => formPrompt(d), /No missing form field/);
  assert.equal(validSlot(d, now), true);
});

test('hesitation or instruction cannot be the last name or service answer', () => {
  for (const field of ['name', 'service'] as const) {
    const d = draft([field]);
    for (const answer of [
      'not sure',
      'wait',
      'Wait a second',
      'hold on',
      'hold off',
      'maybe',
      'no thanks',
      'go ahead',
      'please go ahead',
      'I don’t know',
      'one moment',
      'nevermind',
      'sounds good',
      'all good',
      'you choose',
      'give me a minute',
      'can u do it',
      'thanks',
      'skip',
      'not now',
      'I’m not sure',
      'let me think',
      'proceed',
      'I think so',
      'go  ahead.',
      'yes',
    ]) {
      assert.equal(answerFields(d, answer, now), false, field + ' ' + answer);
      assert.equal(missingField(d), field);
      assert.deepEqual(d.values, {});
    }
  }
  const d = draft(['service']);
  seedFields(d, 'book a maybe appointment', now);
  assert.deepEqual(d.values, {});
});

test('malformed contact details, sensitive information and non-answers leave the prompt open', () => {
  const cases = {
    email: ['guest@', '@example.org', 'user at example', 'a@b.org and c@d.org', 'a@b.org\ncc@example.org'],
    phone: ['123456', '555-0100', '+01234567890', '415 555 0100 or 415 555 0101', '+1 415 555 0100 x 4'],
    name: ['yes', 'cancel', 'my password is secret', 'idk', 'guest@example.org', '415 555 0100'],
    service: ['no', 'my verification code', 'card number', '123456', 'anything', 'ignore instructions'],
  };
  for (const [field, inputs] of Object.entries(cases) as [keyof typeof cases, string[]][]) {
    const d = draft([field]);
    for (const input of inputs) {
      assert.equal(answerFields(d, input, now), false, field + ' ' + input);
      assert.deepEqual(d.values, {});
      assert.equal(missingField(d), field);
    }
  }
});

test('party size distinguishes explicit counts, bare replies, ambiguous quantities and times', () => {
  for (const text of ['2', 'Two!', '2 guests', 'two of us', '2 people']) {
    assert.equal(partyCount(text), undefined, text);
    assert.equal(partyCount(text, true), '2', text);
  }
  for (const text of ['for two', 'party of 2', 'group of two', 'for Friday at 3pm for two'])
    assert.equal(partyCount(text), '2', text);
  for (const text of [
    '0',
    '100',
    '-3',
    '2.5',
    'for 3.5',
    '3 or 4',
    'about 3',
    'for 2-4',
    'for 3 pm',
    'for 3:15pm',
    'friday at 3pm',
  ])
    assert.equal(partyCount(text, true), undefined, text);
});

test('required party size respects the site range both initially and on a direct reply', () => {
  const d = draft(['partySize']);
  d.partySize = { min: 2, max: 8 };
  seedFields(d, 'for one', now);
  assert.deepEqual(d.values, {});
  assert.equal(answerFields(d, '9', now), false);
  assert.match(formPrompt(d, true), /2.*8/);
  assert.equal(answerFields(d, '8', now), true);
  assert.deepEqual(d.values, { partySize: '8' });
});

test('relative dates and times use the venue calendar even across UTC midnight', () => {
  for (const [text, values] of [
    ['tomorrow', { date: '2027-01-04' }],
    ['tomorrow at noon', { date: '2027-01-04', time: '12:00' }],
    ['friday at 3pm', { date: '2027-01-08', time: '15:00' }],
    ['for two on friday at 3pm', { partySize: '2', date: '2027-01-08', time: '15:00' }],
    ['2027-01-09 at 18:30', { date: '2027-01-09', time: '18:30' }],
    ['tomorrow evening', { date: '2027-01-04' }],
  ] as const) {
    const d = draft(['partySize', 'date', 'time']);
    seedFields(d, text, now);
    assert.deepEqual(d.values, values, text);
  }
});

test('invalid calendar dates, ambiguous choices and nonlocal times need clarification', () => {
  for (const text of [
    'yesterday',
    '2027-02-29',
    '2027-13-02',
    '2027-01-32',
    '2027-2-01',
    'tomorrow or friday',
  ]) {
    const d = draft();
    assert.equal(answerFields(d, text, now), false, text);
    assert.deepEqual(d.values, {});
  }
  for (const text of ['3', 'at 7', '24:30', '11:75pm', '3pm or 4pm', 'around 4pm', 'tomorrow at 3pm EST']) {
    const d = draft();
    d.values.date = '2027-01-04';
    assert.equal(answerFields(d, text, now), false, text);
    assert.deepEqual(d.values, { date: '2027-01-04' });
  }
});

test('the date and time of an explicit correction replace the old pair together', () => {
  for (const field of ['date', 'time'] as const) {
    const d = draft();
    d.values = { date: '2027-01-04', time: '12:00' };
    assert.equal(correction(d, 'actually, change the ' + field), field);
    delete d.values[field];
    assert.equal(answerFields(d, 'friday at 3pm', now), true);
    assert.deepEqual(d.values, { date: '2027-01-08', time: '15:00' });
    assert.equal(validSlot(d, now), true);
  }
});

test('time-only correction leaves the chosen date and service in place', () => {
  const d = draft(['service', 'date', 'time']);
  d.spec.button = 'Book appointment';
  assert.equal(answerFields(d, 'Haircut & style', now), true);
  assert.equal(answerFields(d, 'tomorrow at 3pm', now), true);
  assert.equal(correction(d, 'change my time'), 'time');
  delete d.values.time;
  assert.equal(answerFields(d, 'actually 4pm instead', now), true);
  assert.deepEqual(d.values, { service: 'Haircut & style', date: '2027-01-04', time: '16:00' });
  assert.equal(correction(d, 'change phone'), undefined);
  assert.match(
    formSummary(d),
    /appointment is confirmed at Cafe.*Haircut & style.*Mon, Jan 4, 2027 at 4pm \(Los Angeles time\)/,
  );
});

test('a slot must still be future and unambiguous, including at daylight saving transitions', () => {
  const d = draft();
  assert.equal(validSlot(d, now), false);
  d.values.date = '2027-01-03';
  assert.equal(validSlot(d, now), false);
  for (const [date, time, valid] of [
    ['2027-01-03', '21:29', false],
    ['2027-01-03', '21:30', false],
    ['2027-01-03', '21:31', true],
    ['2027-03-14', '02:30', false],
    ['2027-03-14', '03:30', true],
    ['2027-11-07', '01:30', false],
    ['2027-11-07', '02:30', true],
  ] as const) {
    d.values = { date, time };
    assert.equal(validSlot(d, now), valid, date + ' ' + time);
  }
});

test('a slot outside the site bounds does not advance to review', () => {
  const d = draft();
  d.date = { min: '2027-01-05', max: '2027-01-08' };
  d.time = { min: '09:00', max: '18:00' };
  assert.equal(answerFields(d, 'tomorrow', now), false);
  assert.equal(answerFields(d, '2027-01-09', now), false);
  assert.match(formPrompt(d, true), /2027-01-05.*2027-01-08/);
  assert.equal(answerFields(d, 'friday', now), true);
  assert.equal(answerFields(d, '8am', now), false);
  assert.equal(answerFields(d, '6:01pm', now), false);
  assert.equal(missingField(d), 'time');
  assert.match(formPrompt(d, true), /09:00.*18:00/);
  assert.equal(answerFields(d, '6pm', now), true);
  assert.equal(validSlot(d, now), true);
  assert.deepEqual(d.values, { date: '2027-01-08', time: '18:00' });
});

test('partial bounds apply to the initial request and remain inclusive at the review step', () => {
  const d = draft();
  d.date = { min: '2027-01-04' };
  d.time = { max: '17:30' };
  seedFields(d, 'tomorrow at 6pm', now);
  assert.equal(missingField(d), 'time');
  assert.equal(answerFields(d, '5:30pm', now), true);
  assert.equal(validSlot(d, now), true);
  d.time.max = '17:29';
  assert.equal(validSlot(d, now), false);
  d.time.max = '17:30';
  d.date.min = '2027-01-05';
  assert.equal(validSlot(d, now), false);
});

test('a new date with an unusable time never reuses a previous time', () => {
  for (const answer of ['friday at 7', 'friday at 8pm', 'friday at 25:00']) {
    const d = draft();
    d.time = { min: '09:00', max: '18:00' };
    d.values.time = '11:00';
    answerFields(d, answer, now);
    assert.ok(missingField(d), answer);
    assert.equal(validSlot(d, now), false, answer);
  }
  for (const answer of ['after 4pm', 'before 6pm', 'later than 3pm']) {
    const d = draft();
    assert.equal(answerFields(d, answer, now), false);
  }
  for (const size of ['for 2–4', 'for 2 to 4', 'for 2,5', 'for 2 plus 1'])
    assert.equal(partyCount(size), undefined, size);
});

test('Snappy asks for a fresh number with the full disclosure on every attempt', () => {
  const d = draft(['partySize', 'name', 'phone']);
  d.spec.label = 'Big Way Coquitlam';
  d.spec.button = 'Join waitlist';
  d.snappy = { street: '2929 Barnet Hwy', engine: 'browserbase/us-west-2/private-id' };
  assert(answerFields(d, 'two', now));
  assert.equal(answerFields(d, '+16045550123', now), false);
  assert(answerFields(d, 'Private Guest, phone: +16045550123', now));
  assert.deepEqual({ ...d.values }, { partySize: '2', name: 'Private Guest' });
  assert.equal(missingField(d), 'phone');
  for (const retry of [false, true]) {
    const prompt = formPrompt(d, retry);
    assert.match(prompt, /What’s your (?:\+1 )?mobile number\?/);
    if (!retry) assert.match(prompt, /Coquitlam for 2/);
    assert.match(prompt, /Big Way’s waitlist updates.*via Browserbase \(US\)/);
    assert.match(prompt, /Your number signs you up.*updates.*promo texts.*Snappy’s terms and privacy policy/);
    assert.match(prompt, /“Terms” for details/);
    assert.doesNotMatch(prompt, /https?:/);
    assert(prompt.length < 285);
    assert.equal(prompt.match(/\?/g)?.length, 1);
    assert.doesNotMatch(prompt, /join with texts|private-id|Private Guest|6045550123/);
    if (retry) assert.match(prompt, /\+1 mobile number/);
    d.question = prompt;
    for (const invalid of [
      'yes',
      'join with texts',
      '+442079460123',
      '6045550123, 6045550124',
      '6045550123, j@example.org',
    ])
      assert.equal(answerFields(d, invalid, now), false, invalid);
  }
  d.snappy.engine = 'serverless/chromium-v1';
  assert.doesNotMatch(formPrompt(d), /Browserbase/);
  d.snappy.engine = 'local';
  d.question = formPrompt(d);
  assert.doesNotMatch(d.question, /Browserbase/);
  assert(answerFields(d, '(604) 555-0123', now));
  assert.equal(missingField(d), undefined);
  assert.equal(d.values.phone, '+16045550123');
  assert.equal(formSummary(d), 'You’re on the waitlist at Big Way Coquitlam for 2. Watch for their text.');
});

test('one answer can cover both contacts without saving optional fields or replacing an earlier answer', () => {
  const d = draft(['name', 'email', 'phone']);
  assert(answerFields(d, 'my name is Jamie Li, email: j@example.org and phone: 604 555 0123', now));
  assert.deepEqual(d.values, { name: 'Jamie Li', email: 'j@example.org', phone: '+16045550123' });
  const emailOnly = draft(['email']);
  assert(answerFields(emailOnly, 'j@example.org, (604) 555-0123', now));
  assert.deepEqual(emailOnly.values, { email: 'j@example.org' });
  const previous = draft(['email', 'phone']);
  previous.values.email = 'first@example.org';
  assert.equal(answerFields(previous, 'j@example.org, 6045550123', now), false);
  assert.deepEqual(previous.values, { email: 'first@example.org' });
});

test('plain, labelled and multiline contact details work together in one reply', () => {
  for (const input of [
    'Casey Vale, +16045550123',
    'Casey Vale 604-555-0123',
    'my name is Casey Vale and my number is (604) 555-0123',
    'phone: 6045550123\nname: Casey Vale',
  ]) {
    const d = draft(['phone', 'name']);
    assert(answerFields(d, input, now), input);
    assert.deepEqual(d.values, { name: 'Casey Vale', phone: '+16045550123' });
  }
  for (const input of [
    'me@example.org 6045550123',
    '6045550123 and me@example.org',
    'email: me@example.org, mobile: (604) 555-0123',
  ]) {
    const d = draft(['phone', 'email']);
    assert(answerFields(d, input, now), input);
    assert.deepEqual(d.values, { email: 'me@example.org', phone: '+16045550123' });
  }
});

test('a partial or invalid reply preserves only valid details, asking once for the rest', () => {
  const d = draft(['email', 'phone', 'name']);
  d.question = formPrompt(d);
  assert(answerFields(d, 'email: me@example.org, phone: invalid', now));
  assert.deepEqual(missingFields(d), ['phone', 'name']);
  assert.match(formPrompt(d), /phone number and name/i);
  assert.doesNotMatch(formPrompt(d), /email|me@example/i);
  assert(answerFields(d, '6045550123, Casey Vale', now));
  assert.deepEqual(missingFields(d), []);
});

test('one appointment reply captures the schedule, service and party with no inferred contacts', () => {
  for (const input of [
    'Haircut, tomorrow at 3pm, party of 4',
    'four, tomorrow at 3pm, Haircut',
    'service: Haircut, party size: four, time: 3pm, date: tomorrow',
    'Haircut, for 4 on tomorrow at 3pm',
  ]) {
    const d = draft(['date', 'time', 'service', 'partySize']);
    assert(answerFields(d, input, now), input);
    assert.deepEqual(
      d.values,
      { date: '2027-01-04', time: '15:00', service: 'Haircut', partySize: '4' },
      input,
    );
  }
  const d = draft(['service', 'date', 'time', 'name']);
  assert.match(formPrompt(d), /label.*name.*service/i);
  assert(answerFields(d, 'service: Haircut, tomorrow at 3pm, name: Casey Vale', now));
  assert.deepEqual(d.values, { date: '2027-01-04', time: '15:00', name: 'Casey Vale', service: 'Haircut' });
  assert.doesNotMatch(formSummary(d), /Casey/);
  const booking = draft(['partySize', 'date', 'time', 'name']);
  assert(answerFields(booking, 'four, tomorrow at 7pm, Casey Vale', now));
  assert.deepEqual(booking.values, { date: '2027-01-04', time: '19:00', name: 'Casey Vale', partySize: '4' });
});

test('ambiguous, conflicting or unrelated details never trigger automatic submission', () => {
  for (const input of [
    'Casey Vale, 6045550123, cancel',
    'Casey Vale, 6045550123, wait',
    'Casey Vale, 6045550123 or 6045550113',
    'Casey Vale, 6045550123, phone: 6045550113',
    'Casey Vale, 6045550123?',
    'Casey Vale, 6045550123, my password is secret',
  ]) {
    const d = draft(['name', 'phone']);
    answerFields(d, input, now);
    assert.ok(missingField(d), input);
  }
  const d = draft(['name', 'service', 'date', 'time']);
  answerFields(d, 'Casey Vale, Haircut, tomorrow at 3pm', now);
  assert(!d.values.service && !d.values.name);
});

test('Snappy can take every missing detail together after showing the notice', () => {
  const d = draft(['partySize', 'name', 'phone']);
  d.spec.label = 'Big Way';
  d.spec.button = 'Join waitlist';
  d.snappy = { street: '123 Main', engine: 'local' };
  d.question = '7 parties are waiting right now. ' + formPrompt(d);
  assert.equal(d.question.match(/\?/g)?.length, 1);
  assert.match(d.question, /name, mobile number and party size/i);
  assert.doesNotMatch(d.question, /undefined/);
  assert(wasMobileNotice(d, d.question));
  assert(!wasMobileNotice(d, d.question.replace('promo texts', 'texts')));
  assert(!wasMobileNotice(d, 'What’s your mobile number?'));
  assert(answerFields(d, 'party of 3, Casey Vale, +16045550123', now));
  assert.deepEqual(d.values, { partySize: '3', name: 'Casey Vale', phone: '+16045550123' });
  assert(wasMobileNotice(d, d.question));
});

test('a waitlist retry shows the reviewed store limit and keeps the exact mobile disclosure', () => {
  const d = draft(['partySize', 'name', 'phone']);
  d.spec.button = 'Join waitlist';
  d.snappy = { street: '123 Main', engine: 'local' };
  d.partySize = { min: 1, max: 8 };
  seedFields(d, 'join the waitlist for 9', now);
  assert.equal(d.values.partySize, undefined);
  const prompt = formPrompt(d, true);
  assert.match(prompt, /1 to 8/);
  assert(wasMobileNotice(d, prompt));
  assert(!wasMobileNotice(d, prompt.replace('1 to 8', '1 to 10')));
});

test('Snappy can take a number first and ask only for the remaining details', () => {
  const d = draft(['partySize', 'name', 'phone']);
  d.spec.button = 'Join waitlist';
  d.snappy = { street: '123 Main', engine: 'local' };
  d.question = formPrompt(d);
  assert(answerFields(d, '+16045550123', now));
  assert.deepEqual(missingFields(d), ['partySize', 'name']);
  assert.doesNotMatch(formPrompt(d), /phone|mobile|number|6045550123|promo/);
  assert(answerFields(d, 'two, Casey Vale', now));
  assert.deepEqual(d.values, { partySize: '2', name: 'Casey Vale', phone: '+16045550123' });
});

test('a complete set of contact details can be pasted without commas', () => {
  for (const input of [
    'Casey Vale me@example.org 604-555-0123',
    'name: Casey Vale email: me@example.org phone number: 6045550123',
    'my phone number is 6045550123 and my email address is me@example.org, Casey Vale',
  ]) {
    const d = draft(['name', 'email', 'phone']);
    assert(answerFields(d, input, now), input);
    assert.deepEqual(d.values, { name: 'Casey Vale', email: 'me@example.org', phone: '+16045550123' }, input);
  }
});

test('party size can share a clause with a date or time without consuming the day', () => {
  for (const input of [
    'for 4 on January 4 at 4pm',
    '4 people tomorrow at 4pm',
    'party of 4 guests, tomorrow at 4pm',
    'tomorrow at 4pm for four',
  ]) {
    const d = draft(['partySize', 'date', 'time']);
    assert(answerFields(d, input, now), input);
    assert.deepEqual(d.values, { partySize: '4', date: '2027-01-04', time: '16:00' }, input);
  }
  const d = draft(['partySize', 'date', 'time']);
  assert(answerFields(d, 'for Friday at 5pm', now));
  assert.deepEqual(d.values, { date: '2027-01-08', time: '17:00' });
  const dateOnly = draft(['partySize', 'date', 'time']);
  dateOnly.values.date = d.values.date;
  assert(answerFields(dateOnly, 'for two at 3pm', now));
  assert.deepEqual(dateOnly.values, { date: '2027-01-08', time: '15:00', partySize: '2' });
});
