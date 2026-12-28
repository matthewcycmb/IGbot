// Manual integration check. No live credential or real diner is used. Only the
// vendor's documented fictional restaurant is allowed, once, with no redial.
import { randomBytes, randomUUID } from 'node:crypto';
import { bind } from '../src/server/action-provider';
import { createPhoneTables } from '../src/server/phone-tables';
import { actionFollowUp } from '../src/server/action-follow-up';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

if (process.argv[2] !== '--fictional-line') throw Error('Pass --fictional-line to use one free demo call');
process.env.APP_SECRET = randomBytes(32).toString('hex');
process.env.IGBOT_PHONE_DEMO = '1';
delete process.env.IGBOT_PHONE_LIVE;
delete process.env.CALLFORME_KEY;
delete process.env.IGBOT_PHONE_DINER;
const day = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
const input = {
  id: randomUUID(),
  kind: 'restaurant' as const,
  request: 'Maple Street Pizza, Demo · 4 people · ' + day + ' at 19:00',
};
const api = createPhoneTables(bind, input.request)!;
const quote = await api.quote(input);
assert(quote.test && quote.total === '0.00' && quote.provider === 'phone');
const original = globalThis.fetch;
let writes = 0;
globalThis.fetch = async (url, init) => {
  assert.equal(new URL(String(url)).origin, 'https://callforme.tel');
  assert.equal(new Headers(init?.headers).has('Authorization'), false);
  if (init?.method === 'POST') {
    assert.equal(String(url), 'https://callforme.tel/v1/calls');
    assert.equal(++writes, 1);
    assert.equal(JSON.parse(String(init.body)).phone, '+14697707412');
  }
  const r = await original(url, init);
  const d = await r
    .clone()
    .json()
    .catch(() => ({}));
  console.log('Demo service', r.status, d.status, d.demo, d.outcome?.type, d.cost, d.error?.code);
  if (d.demo === true && d.status === 'ended')
    console.log(
      'Fictional call only',
      JSON.stringify({
        success: d.outcome?.success,
        type: d.outcome?.type,
        when: d.outcome?.booked_time,
        reason: d.outcome?.business_needed,
        summary: d.outcome?.summary,
        answers: d.answers?.map((a: { confidence: string; answer: string }) => [a.confidence, a.answer]),
        confirmation: !!d.outcome?.confirmation_number,
        code: d.ended_reason_code,
      }).slice(0, 950),
    );
  return r;
};
let result = await api.commit(input, quote);
assert(
  result.test && result.status === 'pending' && result.reference,
  'The demo did not return a call ID. Do not retry.',
);
const id = result.reference;
for (let i = 0; i < 21 && result.status === 'pending'; i++) {
  await wait(7300);
  result = await api.status(input, quote, id);
  assert.equal(actionFollowUp(input, quote, result), undefined);
}
console.log('Demo only, public messages suppressed. Result', result.status, 'submissions', writes);
assert.equal(writes, 1);
