// Exercise every ordered subset of the supported controls against the
// conversational state machine. No site, model, database or account needed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answerFields,
  missingFields,
  formPrompt,
  formSummary,
  missingField,
  validSlot,
  type FormDraft,
} from '../src/server/form-fields';
import type { FormField, FormSpec, FormValues } from '../src/server/request-form';

const now = '2027-01-04T16:00:00Z';
const answers: Record<FormField, string> = {
  email: 'example.guest@example.org',
  name: 'Example Guest',
  phone: '+16045550123',
  partySize: '3',
  service: 'Haircut',
  date: '2027-01-15',
  time: '17:00',
};
const controls: FormField[] = ['name', 'email', 'phone', 'partySize'];
function* orders(rest: FormField[], prefix: FormField[] = []): Generator<FormField[]> {
  yield prefix;
  for (const field of rest)
    yield* orders(
      rest.filter((f) => f !== field),
      [...prefix, field],
    );
}
test('all 20,354 required-field sequences ask at most one question for every required detail and need no extra review', () => {
  let prompts = 0;
  const distinct = new Set<string>();
  function check(button: FormSpec['button'], fields: FormField[]) {
    const key = button + ' ' + fields.join(',');
    assert(!distinct.has(key));
    distinct.add(key);
    const d: FormDraft = {
      spec: {
        label: 'Example Venue',
        url: 'https://cafe.example/form',
        timeZone: 'America/Vancouver',
        button,
      },
      fields,
      fingerprint: 'fixture',
      values: {},
    };
    const labels: Record<FormField, RegExp> = {
      name: /\bname\b/i,
      email: /\bemail\b/i,
      phone: /\bphone number\b/i,
      partySize: /party size|how many/i,
      date: /\bdate\b/i,
      time: /\btime\b/i,
      service: /\bservice\b/i,
    };
    assert.deepEqual(missingFields(d), fields, key);
    if (fields.length) {
      const message = formPrompt(d);
      assert.equal(message.match(/\?/g)?.length, 1, key);
      assert.doesNotMatch(message, /reply “|confirmed|you’re signed up|you’re on the waitlist/i, key);
      for (const f of Object.keys(labels) as FormField[]) {
        assert.equal(labels[f].test(message), fields.includes(f), key + ' ' + f);
        assert(!message.includes(answers[f]), key);
      }
      assert.match(message, /send the request to cafe\.example/i, key);
      d.question = message;
      prompts++;
      const expected: FormValues = {};
      const response = [...fields]
        .reverse()
        .map((f) => {
          expected[f] = answers[f];
          return (f === 'partySize' ? 'party size' : f) + ': ' + answers[f];
        })
        .join(', ');
      assert(answerFields(d, response, now), key);
      assert.deepEqual(d.values, expected, key);
    }
    assert.equal(missingField(d), undefined, key);
    assert(validSlot(d, now), key);
    const receipt = formSummary(d);
    assert(receipt.includes(d.spec.label), key);
    assert.doesNotMatch(receipt, /\?|reply|cancel/i, key);
    for (const contact of ['email', 'name', 'phone'] as const)
      assert(!receipt.includes(answers[contact]), key);
    if (fields.includes('date')) assert.match(receipt, /Jan 15, 2027 at 5pm \(Vancouver time\)/, key);
    if (fields.includes('service')) assert(receipt.includes(answers.service), key);
    if (fields.includes('partySize')) assert(receipt.includes('for 3'), key);
  }
  for (const fields of orders(controls)) {
    check('Join waitlist', fields);
    check('Sign up', fields);
  }
  for (const fields of orders([...controls, 'service', 'date', 'time'])) {
    if (!fields.includes('date') || !fields.includes('time')) continue;
    check('Book appointment', fields);
    check('Reserve', fields);
  }
  assert.equal(distinct.size, 20354);
  assert.equal(prompts, 20352);
});
