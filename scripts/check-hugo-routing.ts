// Explicit paid smoke check. Fixed synthetic messages, no database,
// Instagram, user contacts or tools. Fail the check if either route is down.
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import { createBotAI, type BotInput } from '../src/server/bot-ai';
import { kimiChat } from '../src/server/kimi-chat';
import { estimateUsage, kimiUsage } from '../src/server/ai-usage';
import { botModel } from '../src/planner/ai';

process.env.IGBOT_BENCHMARK = '1';
const now = '2027-01-04T19:00:00.000Z';
function example(messages: string[], addressed: boolean): BotInput {
  return {
    handle: 'hugo',
    timeZone: 'America/Vancouver',
    now,
    addressed,
    history: messages.map((text, i) => ({
      id: String(i),
      senderId: 'synthetic' + i,
      text,
      at: new Date(Date.parse(now) - (messages.length - i) * 1000).toISOString(),
    })),
  };
}
async function check() {
  assert(
    process.env.APPROVED_SCOPE === 'bot' &&
      process.env.HUGO_KIMI_ENABLED === '1' &&
      process.env.OPENROUTER_API_KEY &&
      process.env.OPENAI_API_KEY,
    'Missing hybrid configuration',
  );
  const measure = async (route: 'astra' | 'kimi', response: Response) => {
    // Only allowlisted numeric quota headers and aggregate usage leave the probe.
    const data = await response.clone().json();
    assert(response.ok);
    const usage = route === 'astra' ? estimateUsage(data) : kimiUsage(data.usage);
    const numeric = (key: string) => {
      const raw = response.headers.get(key);
      return raw && /^\d{1,12}$/.test(raw) ? Number(raw) : null;
    };
    console.log(
      'Hugo synthetic usage',
      JSON.stringify({
        route,
        input: usage.input,
        output: usage.output,
        usd: usage.usd,
        requests: numeric('x-ratelimit-limit-requests'),
        tokens: numeric('x-ratelimit-limit-tokens'),
      }),
    );
    return response;
  };
  const routine = kimiChat(process.env.OPENROUTER_API_KEY, async (url, init) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
    return measure('kimi', await fetch(url, init));
  });
  assert.equal(botModel(), 'gpt-6.3-astra');
  const requests: string[] = [];
  const client = new OpenAI({
    maxRetries: 0,
    timeout: 12000,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(new URL(String(url)).origin, 'https://api.openai.com');
      assert.equal(body.model, 'gpt-6.3-astra');
      assert.equal(body.tools, undefined);
      requests.push('astra');
      return measure('astra', await fetch(url, init));
    },
  });
  const ai = createBotAI(client, undefined, async (question) => {
    requests.push('kimi');
    return routine(question);
  });
  const start = performance.now();
  const first = await ai.decide(example(['Hugo, what is cioppino?'], true));
  assert.deepEqual(requests, ['kimi']);
  assert(first.kind === 'answer' && /seafood|fish|shellfish/i.test(first.text));
  const next = performance.now();
  const second = await ai.decide(example(['Let’s play tennis on Friday at 7pm?', 'yes, I’m in!'], false));
  assert.deepEqual(requests, ['kimi', 'astra']);
  assert(second.kind === 'plan' && second.proposer === 0 && second.localStart === '2027-01-08T19:00');
  console.log(
    'Verified Kimi reply (%d ms) and Astra plan (%d ms).',
    Math.round(next - start),
    Math.round(performance.now() - next),
  );
}
// Two independent pairs at most. Never simulate launch traffic with paid calls.
const pairs = process.argv.includes('--parallel-pair') ? 2 : 1;
const started = performance.now();
Promise.all(Array.from({ length: pairs }, () => check()))
  .then(() => {
    console.log(
      'Hugo verified %d synthetic calls in %d ms',
      pairs * 2,
      Math.ceil(performance.now() - started),
    );
  })
  .catch(() => {
    console.error(
      'Hugo model check failed. Verify the two provider keys, routing settings and model availability.',
    );
    process.exitCode = 1;
  });
