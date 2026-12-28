// Run via node --import tsx scripts/simulate-dining.ts. No credentials or network.
// This covers the deterministic dining routes and outgoing search payloads.
// Menu accuracy, model quality and provider delivery require separate live checks.
import assert from 'node:assert/strict';
import type OpenAI from 'openai';
import { createBotAI, type BotInput } from '../src/server/bot-ai';
import { askForArea, askForCraving, continuesMeal } from '../src/server/dining-request';

const now = '2027-01-04T19:00:00Z';
const handle = 'igbot';
const timeZone = 'America/Vancouver';
const counts = {
  conversations: 0,
  messages: 0,
  groups: 0,
  dms: 0,
  cues: 0,
  clarifications: 0,
  mockSearches: 0,
};
const unique = new Set<string>();
const areas = [
  'Kitsilano',
  'Mount Pleasant',
  'Vancouver',
  'Yaletown',
  'Burnaby',
  'Downtown Vancouver',
  'Gastown',
  'Granville Island',
  'North Vancouver',
  'Richmond',
  'Kerrisdale',
  'Olympic Village',
  'Port Moody',
  'Commercial Drive',
  'False Creek',
];
const msg = (text: string, age = 0, senderId = 'asker') => ({
  text,
  senderId,
  at: new Date(Date.parse(now) - age * 1000).toISOString(),
  id: senderId + age,
});

// An SDK-shaped double cannot reach OpenAI. Check the entire request input,
// including that no names, chat snippets or other metadata slipped through.
let sent: unknown;
const ai = createBotAI({
  responses: {
    parse() {
      assert.fail('A deterministic meal request unexpectedly reached the chat model');
    },
    async create(req: { input: string; store: boolean; tool_choice: string }) {
      counts.mockSearches++;
      assert.equal(req.store, false);
      assert.equal(req.tool_choice, 'required');
      sent = JSON.parse(req.input);
      const text = 'Uncited result\nExample Cafe. Try the wrap. [source]';
      const annotations = [
        {
          type: 'url_citation',
          start_index: text.indexOf('['),
          end_index: text.length,
          url: 'https://example.org/menu',
        },
      ];
      return {
        status: 'completed',
        output: [
          { type: 'web_search_call', status: 'completed', action: { type: 'search' } },
          { type: 'message', content: [{ type: 'output_text', text, annotations }] },
        ],
      };
    },
  },
} as unknown as OpenAI);

async function check(
  history: BotInput['history'],
  expected?: object | typeof askForCraving,
  mode: 'group' | 'dm' | 'cue' = 'group',
) {
  counts.conversations++;
  counts.messages += history.length;
  for (const item of history) unique.add(item.text);
  if (mode === 'dm') counts.dms++;
  else counts.groups++;
  if (mode === 'cue') counts.cues++;
  const result = await ai.decide({
    history,
    now,
    timeZone,
    handle,
    direct: mode === 'dm',
    addressed: mode !== 'dm',
    ...(mode === 'cue' && { cue: { kind: 'food', uncertain: true } }),
  });
  if (!expected || expected === askForCraving) {
    assert.deepEqual(result, { kind: 'answer', text: expected ?? askForArea });
    counts.clarifications++;
    return;
  }
  assert.equal(result.kind, 'restaurant');
  sent = undefined;
  const reply = await ai.restaurants(result.area, result.query, result.limit, result.order);
  assert.deepEqual(sent, expected);
  assert.equal(reply, 'Example Cafe. Try the wrap.\nhttps://example.org/menu');
}

const questions = [
  'What should we eat?',
  'Where should we eat?',
  'Any restaurant ideas?',
  'What should we get for dinner?',
];
for (const area of areas) {
  for (const question of questions) {
    const ask = msg('IGbot, ' + question);
    const known = { area, preferences: 'restaurants' };
    const shared = msg('We’re in ' + area, 40, 'friend');
    await check([shared, ask], askForCraving);
    await check([shared, msg(question)], known, 'cue');
    await check([msg('I’m in ' + area, 50, 'friend'), ask]);
    await check([msg('We’re in ' + area, 900), ask]);
    await check([msg('I’m in ' + area, 40), msg('Forget my location', 10), msg(question)], undefined, 'dm');
    await check([msg('I’m in ' + area, 20), msg(question)], askForCraving, 'dm');
    for (const [reply, preferences] of [
      ['smth random', 'restaurants'],
      ['maybe sushi', 'sushi'],
      ['something spicy', 'spicy'],
      ['no seafood', 'no seafood'],
    ]) {
      const followUp = [shared, msg(ask.text, 30), msg(askForCraving, 15, 'owner'), msg(reply)];
      assert(continuesMeal(followUp, now));
      await check(followUp, { area, preferences });
      await check(followUp, { area, preferences }, 'dm');
    }
    const history = [
      msg('No sushi, under $15 each', 905),
      msg('Talk to Avery at @example 604-555-0102 about https://example.invalid', 120),
      msg('4 of us, one vegetarian', 110),
      msg('No pizza', 90, 'friend'),
      msg('25 minutes before the movie', 75, 'friend'),
      msg(ask.text, 40),
      msg(askForArea, 30, 'owner'),
      msg(area, 0, 'friend'),
    ];
    assert(continuesMeal(history, now));
    await check(history, {
      area,
      preferences: 'vegetarian options, no pizza, quick takeout',
      group: { people: 4, vegetarians: 1, minutes: 25, before: 'movie' },
    });
  }
}

// Vary the actual food, location, party, timing and price in each prompt.
// Every Cartesian combination has a different user-facing message.
const matrixStart = unique.size;
for (const area of areas)
  for (const people of [2, 3, 4, 5, 6, 8])
    for (const diet of ['vegan', 'vegetarian'])
      for (const veto of ['pizza', 'tacos', 'burgers', 'sushi', 'pasta'])
        for (const minutes of [15, 20, 25, 30, 35])
          for (const before of ['movie', 'show', 'train', 'game', 'concert'])
            for (const price of [12, 15, 18, 20, 25]) {
              const i = counts.conversations;
              const direct = i % 3 === 0;
              const prefix = direct ? '' : i % 2 ? 'IGbot, ' : '@igbot ';
              const text =
                prefix +
                `We’re in ${area}. ${people} of us, one ${diet}. No ${veto}. Under $${price} each. ${minutes} minutes before the ${before}. ${questions[i % questions.length]}`;
              await check(
                [msg(text)],
                {
                  area,
                  preferences: `${diet} options, no ${veto}, quick takeout, under $${price}`,
                  group: { people, [diet + 's']: 1, minutes, before },
                },
                direct ? 'dm' : 'group',
              );
            }
const uniqueMealPrompts = unique.size - matrixStart;
assert(uniqueMealPrompts > 100_000);
assert.equal(counts.conversations, counts.mockSearches + counts.clarifications);
console.log(JSON.stringify({ ...counts, uniqueMealPrompts }));
