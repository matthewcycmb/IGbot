// Offline DM regression sweep. Inject the parsed model response and capture
// encrypted queue writes. No customer data, live API, database or training.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import type OpenAI from 'openai';
import type { PoolClient } from 'pg';
import type { Message, Plan } from '../src/planner';
import { allHearts, applyReaction } from '../src/planner/reactions';
import { requestAction } from '../src/server/bot-actions';
import { createBotAI, type BotDecision } from '../src/server/bot-ai';
import { mac, open } from '../src/server/config';
import { allowed, type Owner, type Thread } from '../src/server/db';
import { assistGroup, handleTool, type BotReply } from '../src/server/group-bot';
import { readVoice } from '../src/server/voice';
import { voiceMarker } from '../src/provider/voice';

process.env = {
  NODE_ENV: 'test',
  APPROVED_SCOPE: 'bot',
  BOT_HANDLE: 'igbot',
  APP_SECRET: randomBytes(32).toString('hex'),
  IGBOT_DIRECT_MESSAGES: '1',
  IGBOT_ACTION_URL: 'https://merchant.invalid',
  IGBOT_ACTION_SECRET: 'x'.repeat(32),
};
globalThis.fetch = async () => {
  throw Error('Network use prohibited in this test');
};
const start = Date.parse('2027-01-04T18:00:00Z');
const iso = (t: number) => new Date(t).toISOString();
const chair = {
  active: true,
  account_id: 'fake',
  bot_direct_since: new Date(start - 1),
  enabled_at: new Date(start - 1),
  all_chats: false,
} as Owner;
const names = [
  'chat',
  'restaurant',
  'missing_area',
  'reminder',
  'passive_plan',
  'false_receipt',
  'manual_handoff',
  'echo',
  'transcript',
  'inactive_dm',
  'group_pin',
  'old_context',
];
const outcomes = Object.fromEntries(names.map((k) => [k, { cases: 0, passed: 0 }]));
const examples: { id: number; category: string; error: string }[] = [];
const foods = ['ramen', 'sushi', 'dumplings', 'pasta', 'bbq', 'tacos', 'pho', 'burgers'];
const locations = [
  'Vancouver',
  'Burnaby',
  'Kitsilano',
  'North Vancouver',
  'Surrey',
  'Whistler',
  'Richmond',
  'Victoria',
  'Toronto',
];
const activities = [
  'yoga',
  'dinner',
  'lunch',
  'bowling',
  'dance class',
  'tennis',
  'book club',
  'bike ride',
  'movie night',
];
const phrasings = [
  'remind me about',
  'ping me before',
  'give me a heads-up for',
  'nudge me about',
  'set a reminder for',
];
const intros = ['hey', 'yo', 'hii', 'ok', 'wait', 'hey there', 'hmm', 'k'];
let sent = 0,
  inbound = 0,
  aiCalls = 0;
async function scenario(id: number, family: number) {
  const i = Math.floor(id / names.length);
  const sender = 'peer-' + i;
  const peer = mac('participant', JSON.stringify(['thread-' + id, sender]));
  const at = iso(start + i * 60000);
  const now = iso(Date.parse(at) + 2000);
  const t = {
    id: 'thread-' + id,
    is_group: false,
    bot_approved: true,
    selected: true,
    stopped: false,
    muted: false,
    direct_peer: peer,
    name: 'Direct message',
    started_at: chair.enabled_at!,
    history: null,
    history_until: null,
    synced: true,
    sync_attempts: 0,
    plans: [],
  } satisfies Thread;
  assert(allowed(chair, t));
  assert(!allowed(chair, { ...t, direct_peer: null }));
  const area = locations[i % locations.length],
    food = foods[Math.floor(i / locations.length) % foods.length];
  const title = activities[i % activities.length],
    intro = intros[Math.floor(i / 32) % intros.length];
  const targetDate = iso(start + (4 + (i % 112)) * 86400000).slice(0, 10);
  const clock = (9 + (Math.floor(i / 112) % 12)).toString().padStart(2, '0') + ':00';
  const request: Message = {
    text: intro + ', any easy games for ' + (2 + (i % 8)) + ' tonight?',
    senderId: peer,
    id: 'request-' + id,
    at,
  };
  const history: Message[] = [request];
  const plans: Plan[] = [];
  const replies: BotReply[] = [];
  const db = {
    query: async (sql: string, values: unknown[]) => {
      // Each independent DM case starts with an empty attempt ledger.
      if (family === 6) {
        if (sql === 'SELECT singleton FROM organizer WHERE singleton FOR UPDATE') return { rowCount: 1 };
        if (sql.includes('FROM bot_booking_attempts b LEFT JOIN bot_actions')) return { rows: [] };
        if (sql.startsWith('INSERT INTO bot_booking_attempts')) {
          assert.equal(values[4], 'request');
          return { rowCount: 1 };
        }
        if (sql.startsWith('UPDATE bot_booking_attempts SET manual=true')) return { rowCount: 1 };
      }
      if (!sql.startsWith('INSERT INTO deliveries')) throw Error('Unexpected write or query');
      // queueReply uses clock_timestamp() for due_at. Only the chat,
      // source and encrypted payload are bound parameters.
      assert.equal(values.length, 3);
      const [chat, source, encrypted] = values;
      assert.equal(chat, t.id);
      assert.equal(source, request.id);
      replies.push(open<BotReply>(t.id, encrypted as Buffer));
    },
  } as unknown as PoolClient;
  let decision: BotDecision = { kind: 'answer', text: 'try charades. whoever guesses goes next' };
  let restaurantCalls = 0,
    modelCalls = 0;
  const client = {
    responses: {
      parse: async (params: { input: string; store: boolean; instructions: string }) => {
        modelCalls++;
        aiCalls++;
        assert.equal(params.store, false);
        assert.match(params.instructions, /private one-to-one/i);
        const safe = JSON.parse(params.input);
        assert(safe.addressed);
        assert(!params.input.includes('other thread') && !params.input.includes(peer));
        return {
          status: 'completed',
          output: [{ type: 'message', content: [{}] }],
          output_parsed: { decision },
        };
      },
    },
  } as unknown as OpenAI;
  const ai = createBotAI(client);
  ai.restaurants = async (a, q) => {
    restaurantCalls++;
    assert.deepEqual([a, q], [area, food]);
    return 'Example in ' + a + '\nhttps://example.org';
  };
  inbound++;
  if (family === 1 || family === 2) {
    request.text = intro + ', any ' + food + ' spots' + (family === 1 ? ' in ' + area : '') + '?';
    decision = { kind: 'restaurant', area, query: food };
  } else if (family === 3 || family === 4) {
    const ask = phrasings[Math.floor(i / activities.length) % phrasings.length];
    request.text =
      intro + ', ' + (family === 3 ? ask : 'we have') + ' ' + title + ' on ' + targetDate + ' at ' + clock;
    decision = {
      kind: 'plan',
      title,
      location: null,
      proposer: 0,
      leadMinutes: null,
      localStart: targetDate + 'T' + clock,
    };
  } else if (family === 5) {
    request.text = 'did you get my order for ' + ((i % 12) + 1) + ' ' + food + ' bowls?';
    decision = { kind: 'answer', text: 'your order is confirmed' };
  } else if (family === 6) {
    request.text = 'reserve a table for ' + ((i % 10) + 1) + ' at Example in ' + area;
    const handoff = await requestAction(db, t, request, request.text, undefined, now, async () => ({
      kind: 'restaurant',
      area,
      subject: 'Example',
      count: (i % 10) + 1,
      date: targetDate,
      end: null,
      roundTrip: false,
      time: clock,
      preferences: null,
      from: null,
      to: null,
    }));
    if ((i % 10) + 1 > 8) assert.match(handoff!, /up to eight/);
    else assert.match(handoff!, /https:\/\/www.opentable.ca/);
    assert.doesNotMatch(handoff!, /private dashboard|booked|confirmed/i);
    return;
  } else if (family === 7) {
    request.senderId = 'owner';
  } else if (family === 8) {
    const words = intro + ', what’s a good party game for ' + ((i % 18) + 2) + '?';
    request.text = (await readVoice(
      {},
      chair,
      t,
      {
        ...request,
        senderId: sender,
        chatId: t.id,
        text: voiceMarker('audio-' + i),
        self: false,
        voice: { id: 'audio-' + i, transcript: words },
      },
      'igbot',
      now,
    ))!;
    assert.equal(request.text, words);
  } else if (family === 9) {
    assert(!allowed(chair, { ...t, stopped: true }));
    assert(!allowed({ ...chair, paused: true }, t));
    assert(!allowed(chair, { ...t, muted: true }));
    assert(!allowed(chair, { ...t, bot_approved: false, is_group: true }));
    return;
  } else if (family === 10) {
    request.text = i % 2 ? '/unpin' : 'pin this';
    request.replyTo = 'older';
    history.unshift({ ...request, id: 'older', text: area + ' ' + clock, replyTo: undefined });
    inbound++;
    assert(await handleTool(db, t, history, 'igbot', now));
    assert.equal(replies.length, 1);
    assert(!replies[0].pin);
    assert.match(replies[0].text, /group chats/);
    sent++;
    return;
  } else if (family === 11) {
    history.unshift({ ...request, id: 'old', at: iso(Date.parse(at) - 86400000), text: 'other thread' });
    inbound++;
  }
  await assistGroup(db, t, plans, history, 'America/Vancouver', now, 'igbot', ai);
  assert.equal(modelCalls, family === 7 ? 0 : 1);
  assert.equal(restaurantCalls, family === 1 ? 1 : 0);
  assert.equal(plans.length, family === 3 ? 1 : 0);
  assert.equal(replies.length, [3, 4, 7].includes(family) ? 0 : 1);
  if (family === 3) {
    const p = plans[0];
    assert.equal(p.group, false);
    assert.equal(p.openInvite, false);
    assert.deepEqual(p.participants, [peer]);
    assert(p.reminderAt && p.secondReminderAt);
    assert(!applyReaction(p, 'another person', { at: now, text: '❤️' }));
    assert(!allHearts(p));
    assert(applyReaction(p, peer, { at: now, text: '❤️' }));
    assert(allHearts(p));
    assert.equal(p.status, 'confirmed');
    assert(applyReaction(p, peer, { at: iso(Date.parse(now) + 1000), text: '❤️' }, true));
    assert.equal(p.status, 'confirming');
  }
  if (replies.length) {
    sent++;
    assert.equal(replies[0].quoteId, request.id);
    assert.doesNotMatch(replies[0].text, /[\u2014]|order is confirmed/i);
    if (family === 2) assert.match(replies[0].text, /city|neighbou?rhood/i);
    if ([0, 8, 11].includes(family)) assert.match(replies[0].text, /charades/);
  }
}
const perFamily = Number(process.argv[2] ?? 2000);
assert(Number.isSafeInteger(perFamily) && perFamily > 0 && perFamily <= 10000);
const cases = perFamily * names.length;
let failures = 0;
for (let id = 0; id < cases; id++) {
  const family = id % names.length,
    category = names[family];
  outcomes[category].cases++;
  try {
    await scenario(id, family);
    outcomes[category].passed++;
  } catch (e) {
    failures++;
    if (examples.filter((x) => x.category === category).length < 3)
      examples.push({ id, category, error: String(e).slice(0, 180) });
  }
}
const report = {
  mode: 'offline, synthetic messages, mocked AI results, captured queue writes',
  cases,
  failures,
  inbound,
  aiCalls,
  sent,
  outcomes,
  examples,
};
await mkdir('.local/qa', { recursive: true, mode: 0o700 });
await writeFile('.local/qa/direct-simulation.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(report);
if (failures) process.exitCode = 1;
