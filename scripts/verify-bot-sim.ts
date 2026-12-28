// Re-open all 110k transcripts, checking the expected outcomes separately.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

const dir = '.local/qa/bot';
const summary = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
const ids = new Set<number>(),
  inputs = new Set<string>();
let turns = 0,
  replies = 0;
for (const file of readdirSync(dir).filter((file) => /^part-\d+-\d+\.jsonl\.gz$/.test(file))) {
  const text = gunzipSync(readFileSync(join(dir, file))).toString('utf8');
  for (const line of text.trimEnd().split('\n')) {
    const r = JSON.parse(line);
    assert(Number.isSafeInteger(r.n) && r.n >= 0 && r.n < 110000 && !ids.has(r.n));
    assert(!r.error);
    ids.add(r.n);
    inputs.add(r.group.join(' ').toLowerCase().replace(/\s+/g, ' '));
    turns += r.group.length;
    replies += r.bot.length;
    const sent = r.bot.join('\n');
    assert(!sent.includes('\u2014'));
    if (r.n < 25000) {
      assert(r.bot.length >= 2 && r.bot.length <= 4 && r.group.length >= 9);
      assert(r.bot[0].includes('❤️'));
      assert(/locked in/i.test(r.bot[1]));
      assert(r.group.at(-1).endsWith('❤️'));
    } else {
      assert.equal(r.bot.length, 0);
      if (r.n >= 100000 && r.n < 105000) assert.match(r.group[1], /pin/i);
      if (r.n >= 105000) assert.match(r.group[1], /@instabot1111111/);
    }
  }
}
assert.equal(ids.size, 110000);
assert.equal(summary.ok, ids.size);
assert.equal(inputs.size, ids.size);
assert.equal(summary.messages, turns);
assert.equal(summary.outputs, replies);
console.log({ distinct: inputs.size, turns, replies });
