// Uses only fictional group messages. No provider, chat history or database access.
import assert from 'node:assert/strict';
import { createBotAI } from '../src/server/bot-ai';
import { botModel } from '../src/planner/ai';

const ai = createBotAI();
const now = '2027-01-04T19:00:00Z';
const ask = async (texts: string[], addressed = true) => {
  const started = performance.now();
  const decision = await ai.decide({
    handle: 'igbot',
    timeZone: 'America/Vancouver',
    now,
    addressed,
    history: texts.map((text, i) => ({
      text,
      id: String(i),
      at: new Date(Date.parse(now) - (texts.length - i) * 1000).toISOString(),
      senderId: /^which city/i.test(text) ? 'owner' : 'person' + i,
    })),
  });
  console.log('Model response', decision.kind, Math.round(performance.now() - started), 'ms');
  return decision;
};

console.log('Testing', botModel(), 'with synthetic messages only');
try {
  const answer = await ask(['@igbot what is a good icebreaker game for four friends?']);
  assert.equal(answer.kind, 'answer');
  assert.doesNotMatch(answer.text, /^(?:absolutely|certainly|great question|as an AI)\b/i);
  console.log('General reply:', answer.text);
  const plan = await ask(['Let’s go bowling on Friday at 7pm?', 'yes, I’m in!'], false);
  assert.equal(plan.kind, 'plan');
  assert.equal(plan.localStart, '2027-01-08T19:00');
  assert.equal(plan.proposer, 0);
  console.log('Plan detected:', plan.title, plan.localStart);
  const food = '@igbot find us two ramen spots';
  const question = await ask([food]);
  assert.equal(question.kind, 'answer');
  assert.match(question.text, /where|city|area|neighbou?rhood|location/i);
  console.log('Missing area:', question.text);
  const search = await ask([food, 'which city or neighbourhood?', 'Kitsilano, Vancouver']);
  assert.equal(search.kind, 'restaurant');
  assert.match(search.query, /ramen/i);
  assert.match(search.area, /Kitsilano/i);
  assert.equal(search.limit, 2);
  const started = performance.now();
  const results = await ai.restaurants(search.area, search.query, search.limit);
  assert.match(results, /https:\/\//);
  const sources = results.match(/^https:\/\//gm)?.length;
  assert(sources === 2 || (sources === 1 && results.startsWith('Only found one')));
  console.log('Web search', Math.round(performance.now() - started), 'ms, sources', sources);
  console.log('Live search:', results);
} catch (error) {
  const problem = error as { status?: number; code?: string; param?: string; message?: string };
  // Provider errors can include sensitive details. Only show safe diagnostic fields.
  console.error(
    'Bot check failed',
    problem.status,
    problem.code,
    problem.param,
    !problem.status ? problem.message?.slice(0, 140) : '',
  );
  process.exitCode = 1;
}
