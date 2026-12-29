import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStopCommand } from '../src/planner/evaluate';
import { supportKind } from '../src/server/support';

test('the published support commands accept punctuation, case and the complete privacy request', () => {
  for (const text of ['STOP', 'Unsubscribe', 'unsubscribe please!']) assert(isStopCommand(text));
  assert.equal(supportKind('Please delete my data.'), 'delete');
  assert.equal(supportKind('Privacy request — delete my Hugo data. Private chat last week.'), 'delete');
  assert.equal(supportKind('Can I talk to a human?'), 'human');
  assert.equal(supportKind('/REPORT A PROBLEM: missed a reminder'), 'problem');
});

test('ordinary conversation and other people’s data cannot trigger support actions', () => {
  for (const text of [
    'when does Hugo delete my data?',
    'delete my data from my old laptop',
    'delete their data',
    'do not delete my data',
    'remind me to talk to a human',
    'the menu says report a problem',
    'report a problem to the restaurant',
    'unsubscribe from newsletters',
  ]) {
    assert.equal(supportKind(text), undefined);
    assert(!isStopCommand(text));
  }
});
