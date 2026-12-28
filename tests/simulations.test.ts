import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { simulate, type Result } from './sim/engine';
import { scenarios } from './sim/catalog';

const results: Result[] = [];
test('scenario coverage includes at least 100 distinct conversations', () => {
  assert(scenarios.length >= 100);
  const ids = new Set<string>();
  const conversations = new Map<string, string>();
  for (const { id, title, why, steps, now, group, bot, timeZone, classifier } of scenarios) {
    assert(!ids.has(id), 'Repeated scenario ID ' + id);
    assert(title && why && steps.length >= 2, id + ' has no conversation or rationale');
    ids.add(id);
    const fingerprint = JSON.stringify([
      now,
      group,
      bot,
      timeZone,
      classifier,
      steps.map((s) => [s.from, s.id, s.text, s.at, s.replyTo]),
    ]);
    assert(!conversations.has(fingerprint), id + ' duplicates ' + conversations.get(fingerprint));
    conversations.set(fingerprint, id);
  }
});
for (const scenario of scenarios) {
  test(scenario.id + ' · ' + scenario.title, async () => {
    const result = await simulate(scenario);
    results.push(result);
    assert(!result.failure, [scenario.why, result.failure, JSON.stringify(result.turns.at(-1))].join('\n'));
  });
}
after(() => {
  if (process.env.IGBOT_WRITE_RESULTS === '1') {
    writeFileSync('scenarios.json', JSON.stringify(results), { mode: 0o600 });
  }
});
