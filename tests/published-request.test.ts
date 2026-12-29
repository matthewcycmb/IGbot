import test from 'node:test';
import assert from 'node:assert/strict';
import type { FormDraft } from '../src/server/form-fields';
import { matchPublishedRequest } from '../src/server/published-request';

const now = '2027-03-08T18:00:00.000Z';
const draft = (): FormDraft => ({
  spec: {
    label: 'Cove Studio',
    url: 'https://www.samplecafe.ca/reserve',
    button: 'Reserve',
    published: true,
    timeZone: 'America/Vancouver',
  },
  fields: ['name', 'phone', 'partySize', 'date', 'time'],
  partySize: { min: 1, max: 6 },
  values: {},
  fingerprint: 'fixture',
});
test('only the named venue and supported details can be carried into the form', () => {
  const d = draft();
  assert(matchPublishedRequest(d, 'can you book a table at Cove Studio for 5 tomorrow at 6pm?', now));
  assert.deepEqual(d.values, { date: '2027-03-09', time: '18:00', partySize: '5' });
  for (const request of [
    'reserve a table for 3 at Another Cafe tomorrow at 6pm',
    'reserve a table for 3 tomorrow at 6pm on the patio only',
    'reserve a table for 7 tomorrow at 6pm',
    'reserve a table for 3 tomorrow with Alex',
    'book me a hotel for 3 tomorrow at 6pm',
    'book us a flight for 2 tomorrow',
    'reserve a table for 2 under $25',
    'reserve a table then book a haircut',
  ])
    assert.equal(matchPublishedRequest(draft(), request, now), false, request);
});
test('an appointment request needs a compatible service and must preserve any restrictions', () => {
  const d = draft();
  d.spec.button = 'Book appointment';
  d.fields = ['name', 'phone', 'date', 'time'];
  assert(!matchPublishedRequest(d, 'book me a massage tomorrow', now));
  d.fields.push('service');
  assert(!matchPublishedRequest(d, 'book me a massage with Alex tomorrow', now));
  assert(matchPublishedRequest(d, 'book me a massage tomorrow at 3pm', now));
  assert.deepEqual(d.values, { date: '2027-03-09', time: '15:00', service: 'massage' });
});
