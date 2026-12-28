import assert from 'node:assert/strict';
import { test } from 'node:test';
import OpenAI from 'openai';
import { botModel, plannerModel, agreementClassifier } from '../src/planner/ai';
import { createBotAI } from '../src/server/bot-ai';
import { interpretAction } from '../src/server/action-intent';
import { nudgeContext } from '../src/server/group-nudges';

const now = '2027-01-04T19:00:00.000Z';
const zone = 'America/Vancouver';
const msg = (text: string, i: number, seconds = 0) => ({
  id: String(i),
  at: new Date(Date.parse(now) - seconds * 1000).toISOString(),
  senderId: 'guest' + i,
  text,
});

test('the dedicated profile runs Astra for decisions, actions, search and masked plans independently of the organizer', async (t) => {
  const names = ['APPROVED_SCOPE', 'OPENAI_MODEL', 'IGBOT_MODEL'];
  const before = names.map((k) => process.env[k]);
  t.after(() =>
    names.forEach((k, i) => {
      const v = before[i];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }),
  );
  process.env.APPROVED_SCOPE = 'bot';
  process.env.OPENAI_MODEL = 'organizer-model';
  delete process.env.IGBOT_MODEL;
  assert.equal(botModel(), 'gpt-6.3-astra');
  assert.equal(plannerModel(), botModel());
  const calls: {
    model: string;
    store: boolean;
    reasoning: { effort: string };
    instructions: string;
    input: string;
    max_output_tokens: number;
  }[] = [];
  const outputs: unknown[] = [
    { decision: { kind: 'answer', text: 'Go for the dumplings. Four orders cost $44.' } },
    {
      kind: 'ignore',
      subject: null,
      area: null,
      from: null,
      to: null,
      date: null,
      end: null,
      time: null,
      count: null,
      preferences: null,
      roundTrip: false,
    },
    { proposal: 'invitation', reply: 'accepts' },
  ];
  const client = new OpenAI({
    apiKey: 'stub',
    maxRetries: 0,
    fetch: async (_, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({
        id: 'test',
        object: 'response',
        status: 'completed',
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(outputs.shift() ?? 'no results') }],
          },
        ],
      });
    },
  });
  const ai = createBotAI(client);
  const history = [
    msg('Four of us. $50 all in.', 0, 40),
    msg('Dumplings $11 each, or curry $15', 1, 20),
    msg('IGbot what should we eat?', 2),
  ];
  await ai.decide({ history, now, addressed: true, handle: 'igbot', timeZone: zone });
  await interpretAction({ text: 'Should we order?', now }, client);
  assert(await agreementClassifier(client, plannerModel())({ proposal: 'activity', response: 'yes' }));
  await assert.rejects(ai.restaurants('Vancouver', 'ramen'), /Search unavailable/);
  assert.equal(calls.length, 4);
  for (const req of calls) {
    assert.equal(req.store, false);
    assert.equal(req.model, 'gpt-6.3-astra');
    assert.equal(req.reasoning.effort, 'low');
    assert(req.max_output_tokens >= 768);
  }
  assert.match(calls[0].instructions, /Start every sentence with a capital letter/);
  assert.match(calls[0].instructions, /different people/);
  assert.doesNotMatch(calls[0].instructions, /relaxed lowercase/);
  assert.deepEqual(
    JSON.parse(calls[0].input).messages.map((m: { from: string }) => m.from),
    ['person1', 'person2', 'person3'],
  );
  assert.doesNotMatch(calls[3].input, /dumplings|curry|guest|person1|50/i);
  process.env.APPROVED_SCOPE = 'pilot';
  assert.equal(plannerModel(), 'organizer-model');
  assert.equal(botModel(), 'gpt-6.3-astra');
  process.env.IGBOT_MODEL = 'gpt-6-luna';
  assert.equal(botModel(), 'gpt-6-luna');
  assert.equal(plannerModel(), 'organizer-model');
});

test('the unanswered question keeps recent group constraints beyond four messages, discards stale details and excludes the idk', () => {
  const history = [
    msg('Obsolete plan', 0, 1800),
    msg('Vegan, no dairy please', 1, 780),
    ...Array.from({ length: 6 }, (_, i) => msg('chat ' + i, i + 2, 190 - i)),
    msg('what should we eat?', 8, 20),
    msg('idk', 9, 7),
  ];
  const cue = nudgeContext(history, '8', 'igbot', zone, Date.parse(now));
  assert(cue?.input.cue?.uncertain);
  assert.equal(cue.input.history[0].text, 'Vegan, no dairy please');
  assert.equal(cue.input.history.at(-1)?.id, '8');
  const many = [
    ...Array.from({ length: 25 }, (_, i) => msg('chat ' + i, i + 10, 80 - i)),
    ...history.slice(-2),
  ];
  assert.equal(nudgeContext(many, '8', 'igbot', zone, Date.parse(now))?.input.history.length, 20);
});
