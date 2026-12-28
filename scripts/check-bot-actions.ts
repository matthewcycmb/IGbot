// Synthetic AI check. No chat access, provider connections or merchant API calls.
import assert from 'node:assert/strict';
import { actionCue, interpretAction, prepareAction, type Draft } from '../src/server/action-intent';

const now = '2027-01-04T19:00:00Z';
const ask = async (text: string, expected: Draft['kind'], prior?: Draft) => {
  if (!prior) assert(actionCue(text));
  const started = performance.now();
  const draft = await interpretAction({ text, now, prior });
  console.log('Interpreted', draft.kind, Math.round(performance.now() - started), 'ms');
  assert.equal(draft.kind, expected);
  return draft;
};

function result(draft: Draft, host: string) {
  const prepared = prepareAction(draft, now);
  assert('url' in prepared);
  assert.equal(new URL(prepared.url).hostname, host);
  console.log(prepared.request);
  return prepared.request;
}

try {
  const table = await ask(
    'book us a table at Example Grill in Vancouver for 4 this Friday at 7pm',
    'restaurant',
  );
  assert.match(result(table, 'www.opentable.ca'), /4 people · 2027-01-08 at 19:00/);
  const air = await ask('book me a flight from YVR to YYZ on February 12, 2027', 'flight');
  assert.equal(result(air, 'www.ca.kayak.com'), 'YVR to YYZ on 2027-02-12 · 1 adult');
  const stay = await ask('find us an Airbnb in Whistler', 'stay');
  assert('ask' in prepareAction(stay, now));
  const details = await ask('February 11 to 14, 2027 for 3 guests', 'stay', stay);
  assert.match(result(details, 'www.airbnb.ca'), /Whistler.*2027-02-11 to 2027-02-14 · 3 guests/);
  const item = await ask('buy 2 blue water bottles under $20 each', 'purchase');
  assert.match(result(item, 'www.google.com'), /2 × .*blue.*20/i);
  assert(!actionCue('what order should we watch the trilogy in?'));
  await ask('my sister bought a flight last year. why do flight prices change?', 'ignore');
} catch (error) {
  console.error(
    error instanceof assert.AssertionError ? error.message : 'Draft check failed. No merchant was contacted.',
  );
  process.exitCode = 1;
}
