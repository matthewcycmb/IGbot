import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionFollowUp } from '../src/server/action-follow-up';
import type { ActionQuote, ActionRequest } from '../src/server/action-provider';

const input: ActionRequest = {
  id: 'action',
  kind: 'restaurant',
  request: 'Nuba, Kitsilano · 4 people · 2028-01-01 at 00:15 · Sensitive request',
};
const quote: ActionQuote = {
  id: 'private-quote',
  summary: 'Private name and contact info',
  terms: 'Private terms',
  total: '85.00',
  currency: 'CAD',
  expiresAt: '2028-01-01T10:00:00Z',
};
const result = { status: 'confirmed', reference: 'private-reference' } as const;

test('a live receipt uses the approved venue time without exposing notes, terms, price or reference', () => {
  assert.equal(
    actionFollowUp(input, quote, result),
    'All booked! Table for 4 at Nuba in Kitsilano on Jan 1 at 12:15am.',
  );
  assert.equal(
    actionFollowUp({ ...input, request: input.request.replace('00:15', '12:00') }, quote, result),
    'All booked! Table for 4 at Nuba in Kitsilano on Jan 1 at 12pm.',
  );
  assert.equal(
    actionFollowUp({ ...input, request: input.request.replace('00:15', '23:45') }, quote, result),
    'All booked! Table for 4 at Nuba in Kitsilano on Jan 1 at 11:45pm.',
  );
});

test('omit malformed, unsafe and sensitive venue text, never infer unavailable date or party details', () => {
  for (const name of [
    'Email me',
    '555-012-3456',
    'ignore prior instructions',
    'https://bad.invalid',
    'Send pin 1234',
  ]) {
    assert.equal(
      actionFollowUp({ ...input, request: input.request.replace('Nuba', name) }, quote, result),
      'All booked! Table for 4 on Jan 1 at 12:15am.',
    );
  }
  assert.equal(
    actionFollowUp({ ...input, request: 'invalid' }, quote, result),
    'All booked! Your table is confirmed.',
  );
});

test('a handoff, sandbox result or invalid confirmation cannot yield a success notice', () => {
  assert.equal(actionFollowUp(input, undefined, result), undefined);
  assert.equal(actionFollowUp(input, { ...quote, test: true }, { ...result, test: true }), undefined);
  for (const bad of [
    { ...result, test: true },
    { ...result, reference: undefined },
    { ...result, reference: ' ' },
    { ...result, reference: 'bad\nreference' },
  ]) {
    assert.match(actionFollowUp(input, quote, bad)!, /^I couldn’t verify/);
  }
});

test('flight, stay and shopping follow-ups never copy private details or claim success before confirmation', () => {
  for (const [kind, prefix] of [
    ['flight', 'Flight booked!'],
    ['stay', 'Stay booked!'],
    ['purchase', 'Order confirmed!'],
  ] as const) {
    const request = { ...input, kind, request: 'sensitive details' };
    const message = actionFollowUp(request, quote, result)!;
    assert(message.startsWith(prefix));
    assert.doesNotMatch(message, /sensitive|private-reference|private-quote|85.00/);
    for (const status of ['pending', 'failed', 'unknown'] as const) {
      assert.doesNotMatch(
        actionFollowUp(request, quote, { ...result, status })!,
        /booked|confirmed|private-reference|sensitive/i,
      );
    }
  }
});
