// Offline browser smoke test. Run with node --import tsx scripts/check-browser-tables.ts.
import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import https, { type RequestOptions } from 'node:https';
import { Readable, Writable } from 'node:stream';
import { mock } from 'node:test';
import { bind, createActionProvider } from '../src/server/action-provider';
import { createBrowserTables } from '../src/server/browser-tables';

const venue = 'Fixture Cafe, Vancouver';
const endpoint = 'https://restaurant.example/book';
const guest = { name: 'Test Diner', email: 'guest+igbot@example.org' };
const input = {
  kind: 'restaurant' as const,
  id: 'action-01',
  request: venue + ' · 4 people · 2099-01-02 at 19:00',
};
const terms = 'No deposit, booking fee, cancellation fee or no-show fee. Pay at the restaurant.';
const heading = venue + ' 2099-01-02 at 19:00 for 4';
const available = `<h1>${heading}</h1><p>${terms}</p>
<form method="post" action="/book">
  <input type="hidden" name="venue" value="${venue}">
  <input type="hidden" name="party_size" value="4">
  <input type="hidden" name="date" value="2099-01-02">
  <input type="hidden" name="time" value="19:00">
  <label>Name <input name="name" required></label>
  <label>Email <input type="email" name="email" required></label>
  <label>Request ID <input name="request_id" required></label>
  <button type="submit">Book table</button>
</form>`;
let form = available;
let receipt = `<h1>Confirmed ${heading}</h1><p>${terms}</p><p>${input.id}</p><output>RES-1001</output>`;
let addresses = ['93.184.216.34'];
let statusCode = 200;
const requests: { url: string; headers: RequestOptions['headers']; body: string; method: string }[] = [];
// Mock only the DNS and TLS boundaries. Playwright itself uses real headless Chrome.
mock.method(Resolver.prototype, 'resolve4', async () => addresses);
mock.method(https, 'request', (url: URL, options: RequestOptions, respond: (res: Readable) => void) => {
  let body = '';
  const { method = '', headers } = options;
  return new Writable({
    write(chunk, _, done) {
      body += chunk.toString();
      done();
    },
    final(done) {
      requests.push({ url: url.href, headers, body, method });
      const html = method === 'POST' ? receipt : form;
      respond(
        Object.assign(Readable.from([Buffer.from(html)]), {
          statusCode,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      );
      done();
    },
  });
});

delete process.env.OPENTABLE_CLIENT_ID;
delete process.env.IGBOT_ACTION_URL;
const native = process.argv.includes('--native');
if (native) {
  if (process.env.HUGO_ISOLATED_DESKTOP !== '1')
    throw Error('Run native checks only on an explicitly isolated desktop.');
  process.env.IGBOT_TABLE_BROWSER = 'agent-desktop';
} else delete process.env.IGBOT_TABLE_BROWSER;
process.env.APP_SECRET = '0'.repeat(64);
process.env.IGBOT_BROWSER_TABLES = JSON.stringify({ guest, venues: { [venue]: endpoint } });
const provider = createActionProvider('restaurant', input.request)!;
assert.ok(provider);
for (const invalid of ['Another cafe', 'https://example.net/', 'Fixture Cafe, Burnaby']) {
  assert.equal(createBrowserTables(bind, input.request.replace(venue, invalid)), undefined);
}
for (const invalid of ['2000-01-02', '2099-02-31']) {
  assert.equal(createBrowserTables(bind, input.request.replace('2099-01-02', invalid)), undefined);
}
for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.10', '192.168.1.1']) {
  addresses.push(ip);
  await assert.rejects(provider.quote(input));
  addresses.pop();
}
assert.equal(requests.length, 0);
statusCode = 302;
await assert.rejects(provider.quote(input));
statusCode = 200;
const quote = await provider.quote(input);
if (native) {
  assert.match(quote.summary, /Isolated agent-desktop/);
  // A separate browser must never consume an approved desktop quote.
  process.env.IGBOT_TABLE_BROWSER = 'local';
  const local = createBrowserTables(bind, input.request)!;
  assert.equal((await local.commit(input, quote)).status, 'failed');
  process.env.IGBOT_TABLE_BROWSER = 'agent-desktop';
}
assert.equal(quote.terms, terms);
assert.equal(quote.total, '0.00');
assert.equal(requests.length, 2);
for (const request of requests) {
  assert.equal(request.method, 'GET');
  assert.equal(request.url, endpoint + '?party_size=4&date=2099-01-02&time=19%3A00');
  assert.equal(request.body, '');
}
assert.equal((await provider.commit(input, { ...quote, terms: 'Altered' })).status, 'failed');
assert.equal(requests.length, 2);
for (const changed of [
  available.replace(terms, 'A card is required.'),
  available.replace('19:00', '20:00'),
  available.replace('value="4"', 'value="5"'),
  available.replace('/book', 'https://other.example/book'),
  available.replace('<button', '<input name="card"><button'),
]) {
  form = changed;
  assert.equal((await provider.commit(input, quote)).status, 'failed');
}
const posts = () => requests.filter((r) => r.method === 'POST');
assert.equal(posts().length, 0);
form = available;
const confirmation = await provider.commit(input, quote);
assert.deepEqual(confirmation, { status: 'confirmed', reference: 'RES-1001' });
assert.equal(posts().length, 1);
assert.equal(posts()[0].url, endpoint);
assert.deepEqual(posts()[0].headers, {
  Accept: 'text/html',
  'Content-Type': 'application/x-www-form-urlencoded',
  'Idempotency-Key': input.id,
});
assert.deepEqual(Object.fromEntries(new URLSearchParams(posts()[0].body)), {
  venue,
  party_size: '4',
  date: '2099-01-02',
  time: '19:00',
  ...guest,
  request_id: input.id,
});
const second = { ...input, id: 'action-02' };
receipt = receipt.replace(input.id, second.id).replace('19:00', '20:00');
assert.equal((await provider.commit(second, await provider.quote(second))).status, 'unknown');
assert.equal((await provider.status(second)).status, 'unknown');
assert.equal(posts().length, 2);
console.log(
  (native ? 'Isolated agent-desktop' : 'Offline Chrome') +
    ' passed. Quote sent no booking. Changed forms blocked. One POST per approved request. Mismatched receipt left unconfirmed.',
);
