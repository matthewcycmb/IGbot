// Rebuild the synthetic cases and audit the persisted observations without
// importing Hugo's decision code. No browser/network/model is used in this step.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { scenario, services, total } from './booking-cases';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const base = '.local/booking-qa/';
const summary = JSON.parse(readFileSync(base + 'report.json', 'utf8'));
const inputs = [
  'scripts/verify-bookings.ts',
  'scripts/booking-cases.ts',
  'src/server/concierge-browser.ts',
  'src/server/concierge-routing.ts',
  'src/server/salon-language.ts',
  'src/server/appointment-plan.ts',
  'src/server/form-fields.ts',
  'src/server/hugo-safety.ts',
  'src/zone.ts',
];
assert.equal(
  summary.version,
  digest(inputs.map((f) => digest(readFileSync(f, 'utf8'))).join('')),
  'Rerun test:bookings after changing inputs',
);
assert.equal(summary.unchanged, true);
assert.equal(summary.blocked, 0);
assert.deepEqual(summary.errors, {});
assert.equal(total, 100000);
const hash = createHash('sha256');
const ids = new Set<string>();
const intents = new Map<string, string>();
const quotes = new Set<string>();
let rows = 0;
const outcomes: Record<string, number> = {};
const byService: Record<string, Record<string, number>> = {};
const counts: Record<string, number> = {};
const stream = createReadStream(base + 'results.tsv.gz').pipe(createGunzip());
for await (const line of createInterface({ input: stream })) {
  hash.update(line + '\n');
  const [id, key, expected, result, stage, error, quote, body, ...extra] = line.split('\t');
  assert.equal(Number(id), rows);
  assert.equal(extra.length, 0);
  const s = scenario(rows++);
  const wanted = [
    'confirmed',
    'confirmed',
    'confirmed',
    'confirmed',
    'confirmed',
    'stopped',
    'stopped',
    'stopped',
    'uncertain',
    'uncertain',
  ][s.i % 10];
  assert.equal(key, digest(JSON.stringify([s.dm, s.now, s.venue, s.first, s.second, s.contact, s.receipt])));
  assert.equal(ids.has(key), false);
  ids.add(key);
  if (s.i % 10 === 0) {
    assert.equal(intents.has(s.dm), false, id);
    intents.set(s.dm, quote);
  }
  assert.equal(quote, intents.get(s.dm), 'quote changed at case ' + id);
  quotes.add(quote);
  assert.match(quote, /^[a-f0-9]{64}$/);
  assert.equal(expected, wanted, id);
  assert.equal(error, '', id);
  assert.equal(result, wanted, id);
  if (wanted === 'stopped') {
    assert.equal(stage, 'recheck');
    assert.equal(body, '');
  } else {
    assert.equal(stage, 'receipt');
    // HTML alternates whether the picker precedes the contact controls.
    // Independently encode the requested fields, including field order.
    const form = Object.entries(s.body);
    if (Math.floor(s.i / 50) % 2 === 0) form.splice(form.length - 3, 0, form.pop()!);
    assert.equal(body, digest(new URLSearchParams(form).toString()), id);
  }
  const group = (byService[s.venue.service] ??= {});
  group[wanted] = (group[wanted] ?? 0) + 1;
  outcomes[wanted] = (outcomes[wanted] ?? 0) + 1;
  counts[s.caseType] = (counts[s.caseType] ?? 0) + 1;
}
assert.equal(hash.digest('hex'), summary.resultHash);
assert.equal(rows, total);
assert.equal(ids.size, total);
assert.equal(intents.size, 10000);
assert.equal(quotes.size, 10000);
assert.equal(summary.tests, rows);
assert.equal(summary.distinct, ids.size);
assert.equal(summary.requests, intents.size);
assert.equal(Object.keys(counts).length, 10);
assert(Object.values(counts).every((n) => n === 10000));
assert.equal(Object.keys(byService).length, services.length);
assert.deepEqual(summary.byService, byService);
assert.deepEqual(outcomes, summary.counts);
console.log({
  rows,
  uniqueRequests: intents.size,
  uniqueQuotes: quotes.size,
  services: services.length,
  outcomes,
  counts,
  sha256: summary.resultHash,
});
