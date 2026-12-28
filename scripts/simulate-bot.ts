// Dedicated account regression, using only invented conversations.
// Run with node --import tsx scripts/simulate-bot.ts. No runtime credentials.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chatVoice } from '../src/server/chat-voice';
import { invitation } from '../tests/scale/invitations';
import { evaluate, receiptText, reminderText, type Message } from '../src/planner';
import { acceptsReaction, applyReaction } from '../src/planner/reactions';
import { actionCue, prepareAction, privateDetails } from '../src/server/action-intent';
import { pinRequest } from '../src/server/bot-pins';
import { addressedText } from '../src/server/group-bot';

const agree = [
  'yeah',
  'sounds good',
  'i’m down',
  'bet',
  'count me in',
  'i can make it',
  'ok bet',
  'let’s do it',
  'perfect',
  'deal',
];
const unsure = [
  'maybe',
  'i’ll let you know',
  'lemme check',
  'not sure yet',
  'idk yet',
  'what time again?',
  'depends',
  'i might be down',
  'i’ll check',
  'if i can',
];
const decline = [
  'no',
  'can’t make it',
  'nope',
  'not this time',
  'out of town',
  'nah i’m out',
  'i’m busy',
  'sorry i can’t',
  'already got plans',
  'pass',
];
const unrelated = [
  'who has my keys',
  'look at this lol',
  'my phones dead',
  'that video 😭',
  'u see the game?',
  'my dog is asleep',
  'where did u get those shoes',
  'send that pic',
  'who took the aux',
  'anyone still up',
];
const iso = (n: number) => new Date(n).toISOString();
const batch = 25_000;
const total = 110_000;
const root = process.argv.includes('--smoke') ? '.local/qa/bot-smoke' : '.local/qa/bot';
const day = 86400000;
const seconds = 1000;
const tag = 'instabot1111111';
const textId = (s: string) =>
  createHash('sha256').update(s.toLowerCase().replace(/\s+/g, ' ')).digest('hex').slice(0, 24);
type RecordResult = { n: number; family: string; group: string[]; bot: string[]; error?: string };
function checkCopy(s: string) {
  assert(
    !/[\u2014]|as an ai|personal assistant|happy to help|great question|^of course[!,]/i.test(s),
    'Copy contains a banned character or stock phrase',
  );
  assert(s.trim().length > 0 && s.length <= 450, 'Missing or unusually long reply');
}
async function replay(n: number): Promise<RecordResult> {
  const i = n % batch;
  const v = Math.floor(n / batch);
  const script = invitation(i);
  const start = Date.parse(script.now!);
  const last = script.steps.at(-1)!;
  const who = (from: string) => (from === 'owner' ? 'sam' : 'jo');
  const history: Message[] = [];
  const group: string[] = [],
    bot: string[] = [];
  const family =
    n >= 100000
      ? n < 105000
        ? 'Quoted pins'
        : 'Requests and privacy'
      : ['Agreements', 'Uncertain replies', 'Declines', 'Topic changes'][v];
  const result: RecordResult = { n, family, group, bot };
  const note = (name: string, text: string) => {
    const m = { id: 'm' + group.length, at: iso(start + group.length * seconds), senderId: name, text };
    history.push(m);
    group.push(name + ': ' + text);
    return m;
  };
  try {
    const variant = (i + Math.floor(i / 100) + Math.floor(i / 1000)) % 10;
    if (n < 100000) {
      const person = who(script.steps[0].from);
      const other = who(last.from);
      const steps = script.steps.slice(0, -1).map((s) => s.text);
      // Vary the interruption and keep activity, calendar, clock and venue fixed.
      const response = [
        last.text.toLowerCase().startsWith('yes, at ') ? last.text : agree[variant],
        unsure[variant],
        decline[variant],
        unrelated[variant],
      ][v];
      const run = () =>
        evaluate(
          {
            bot: true,
            group: true,
            history,
            now: history.at(-1)!.at,
            plans: [],
            timeZone: script.timeZone!,
            organizer: 'Test',
            backfill: false,
          },
          null,
        );
      for (const text of steps) {
        note(person, text);
        const before = await run();
        assert.equal(before.prompts.length, 0, 'Launched before a second person');
      }
      const answer = note(other, response);
      const { plans, prompts } = await run();
      assert(!prompts.length || v === 0, 'Mistook uncertainty, refusal or a topic change for consent');
      if (v === 0) {
        assert.equal(prompts.length, 1, 'Missed a clear agreement');
        assert.equal(plans.length, 1, 'Wrong plan count');
        const p = plans[0],
          expected = last.plan!;
        assert.equal(p.startsAt, expected.startsAt, 'Wrong local time');
        assert.equal(p.title, expected.title, 'Wrong activity');
        assert.equal(p.location ?? null, expected.location, 'Wrong venue');
        assert.deepEqual(p.participants, [person, other], 'Wrong voters');
        assert.equal(p.status, 'confirming');
        assert(prompts[0].text.includes('❤️'), 'No consent prompt');
        bot.push(chatVoice(prompts[0].text, 'update'));
        const due = [day, 7200000]
          .map((delta) => Date.parse(expected.startsAt!) - delta)
          .filter((ms) => ms > Date.parse(answer.at))
          .map(iso);
        assert.deepEqual([p.reminderAt, p.secondReminderAt].filter(Boolean), due, 'Bad reminder deadline');
        p.promptAt = answer.at;
        p.promptId = 'prompt';
        const vote = (sender: string, text: string, replyTo = 'prompt', remove = false) => {
          const m = { ...note(sender, text), replyTo };
          if (acceptsReaction(p, m, m.at)) applyReaction(p, sender, m, remove);
        };
        vote('max', '❤️');
        vote(person, '❤️', 'stale');
        vote(other, '👍');
        assert.deepEqual(p.yes, [], 'Bystander, stale vote or emoji confirmed');
        vote(person, '❤️');
        vote(person, '❤️');
        assert.deepEqual(p.yes, [person], 'A duplicate heart counted twice');
        vote(other, '❤️');
        assert.equal(p.status, 'confirmed', 'Two valid hearts did not confirm');
        bot.push(chatVoice(receiptText(p, 'Test'), 'update'));
        for (const [k] of due.entries()) bot.push(chatVoice(reminderText(p, 'Test', k === 1), 'update'));
        vote(other, '❤️', 'prompt', true);
        assert.equal(p.status, 'confirming', 'A removed heart is still active');
      }
      return result;
    }
    const sample = script.steps.map((s) => s.text).join(' ');
    if (n < 105000) {
      const target = note('jo', sample);
      const command = [
        '/pin',
        'pin this',
        'pls pin that',
        'could you pin this for us?',
        '/unpin',
        'unpin this',
        'please unpin that',
        'pin this message please',
        'can u pin it',
        'pin that for everyone',
      ][variant];
      const latest = { ...note('sam', command), replyTo: target.id };
      const pin = pinRequest(command, latest, [target, latest]);
      assert.equal(pin?.pin?.messageId, target.id);
      assert.equal(pin?.pin?.pinned, !command.includes('unpin'));
      assert(!pinRequest(command, { ...latest, replyTo: 'gone' }, [target, latest])?.pin);
      assert(!pinRequest(command, { ...latest, at: iso(start + day) }, [target, latest])?.pin);
      assert(!pinRequest(command, { ...latest, senderId: 'owner' }, [target, latest])?.pin);
      return result;
    }
    const kind = (['restaurant', 'flight', 'stay', 'purchase'] as const)[i % 4];
    const count = 1 + (Math.floor(i / 4) % 8);
    const day0 = iso(Date.UTC(2028, 3, 1 + Math.floor((i - 5000) / 32))).slice(0, 10);
    const end = iso(Date.parse(day0) + day * 2).slice(0, 10);
    const q = {
      restaurant: 'reserve a table at Example Grill in Vancouver for ' + count + ' at 7pm on ' + day0,
      flight: 'find flights YVR to SFO for ' + count + ' on ' + day0,
      stay: 'find an Airbnb in Whistler for ' + count + ' ' + day0 + ' to ' + end,
      purchase: 'buy ' + count + ' blue mugs for the party on ' + day0,
    }[kind];
    note('jo', sample);
    const ask = note('sam', '@' + tag + ' ' + q);
    const words = addressedText(ask.text, tag);
    assert.equal(words, q);
    assert(actionCue(words));
    assert(!actionCue('don’t ' + q));
    assert(!actionCue('remind me to ' + q));
    assert(!addressedText('@' + tag + 'other ' + q, tag));
    assert(privateDetails('call me at 604-555-' + String(i).padStart(4, '0')));
    const d = {
      kind,
      subject: kind === 'purchase' ? 'blue mugs' : kind === 'restaurant' ? 'Example Grill' : null,
      area: kind === 'stay' ? 'Whistler' : 'Vancouver',
      from: 'YVR',
      to: 'SFO',
      date: day0,
      end: kind === 'stay' ? end : null,
      roundTrip: false,
      count,
      time: '19:00',
      preferences: null,
    };
    const prepared = prepareAction(d, '2027-01-04T18:00:00Z');
    assert('url' in prepared, 'Missing handoff');
    assert.equal(
      new URL(prepared.url).hostname,
      {
        restaurant: 'www.opentable.ca',
        flight: 'www.ca.kayak.com',
        stay: 'www.airbnb.ca',
        purchase: 'www.google.com',
      }[kind],
    );
    assert('ask' in prepareAction({ ...d, count: null }, '2027-01-04T18:00:00Z'));
    assert.equal(addressedText('IGbot, ' + q, tag), q);
    return result;
  } catch (e) {
    result.error = e instanceof Error ? e.message.slice(0, 240) : 'Unknown error';
    return result;
  } finally {
    for (const s of bot)
      try {
        checkCopy(s);
      } catch (e) {
        result.error = (e as Error).message;
      }
  }
}

const workers = 3;
const quick = process.argv.includes('--smoke');
if (process.argv[2] === 'part') {
  const off = Number(process.argv[3]),
    stride = quick === true ? 199 : 1;
  const rows: RecordResult[] = [];
  const counts: Record<string, { tested: number; ok: number; messages: number; outputs: number }> = {};
  const failed: Record<string, number> = {};
  const seen = new Set<string>();
  const keys: string[] = [];
  let chunks = 0;
  for (let n = off * stride; n < total; n += workers * stride) {
    const r = await replay(n);
    const k = textId(r.group.join('\n'));
    keys.push(k);
    const row = (counts[r.family] ??= { tested: 0, ok: 0, messages: 0, outputs: 0 });
    row.tested++;
    row.messages += r.group.length;
    row.outputs += r.bot.length;
    if (!r.error) row.ok++;
    else failed[r.error] = (failed[r.error] ?? 0) + 1;
    if (r.error && !seen.has(r.error)) {
      seen.add(r.error);
      process.send!({ example: r });
    }
    rows.push(r);
    if (rows.length === 2000 || n + workers * stride >= total) {
      const path = join(root, 'part-' + off + '-' + chunks++ + '.jsonl.gz');
      writeFileSync(
        path,
        gzipSync(
          rows
            .splice(0)
            .map((r) => JSON.stringify(r))
            .join('\n') + '\n',
          { level: 2 },
        ),
        { mode: 0o600 },
      );
      process.send!({ keys: keys.splice(0) });
    }
  }
  process.send!({ counts, failed });
} else {
  const t = performance.now();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const results: Record<string, { tested: number; ok: number; messages: number; outputs: number }> = {};
  const examples: RecordResult[] = [],
    errors: Record<string, number> = {};
  const distinct = new Set<string>();
  let processed = 0;
  await Promise.all(
    Array.from({ length: workers }, async (_, index) => {
      const p = fork(fileURLToPath(import.meta.url), ['part', String(index), ...(quick ? ['--smoke'] : [])], {
        env: { HOME: process.env.HOME, PATH: process.env.PATH, NODE_ENV: 'test' },
        execArgv: ['--import', 'tsx'],
      });
      p.on('message', (message) => {
        const {
          keys,
          example,
          counts = {},
          failed = {},
        } = message as {
          keys?: string[];
          example?: RecordResult;
          counts?: typeof results;
          failed?: typeof errors;
        };
        if (example && examples.length < 25) examples.push(example);
        for (const k of keys ?? []) distinct.add(k);
        if (keys) {
          processed += keys.length;
          if (processed % 20000 === 0) console.log('Processed', processed);
        }
        for (const k of Object.keys(counts ?? {})) {
          const row = (results[k] ??= { tested: 0, ok: 0, messages: 0, outputs: 0 });
          for (const field of ['tested', 'ok', 'messages', 'outputs'] as const)
            row[field] += counts[k][field];
        }
        for (const k of Object.keys(failed ?? {})) errors[k] = (errors[k] ?? 0) + failed[k];
      });
      const [code] = await once(p, 'exit');
      assert.equal(code, 0);
    }),
  );
  const sums = Object.values(results).reduce(
    (s, r) => ({
      tested: s.tested + r.tested,
      ok: s.ok + r.ok,
      messages: s.messages + r.messages,
      outputs: s.outputs + r.outputs,
    }),
    { tested: 0, ok: 0, messages: 0, outputs: 0 },
  );
  assert.equal(sums.tested, quick ? Math.ceil(total / 199) : total);
  const summary = {
    ...sums,
    distinct: distinct.size,
    results,
    errors,
    examples,
    ms: Math.round(performance.now() - t),
    at: new Date().toISOString(),
  };
  writeFileSync(join(root, quick ? 'smoke.json' : 'results.json'), JSON.stringify(summary, null, 2), {
    mode: 0o600,
  });
  console.log(JSON.stringify({ ...summary, examples: examples.slice(0, 3) }, null, 2));
  if (sums.ok !== sums.tested) process.exitCode = 1;
}
