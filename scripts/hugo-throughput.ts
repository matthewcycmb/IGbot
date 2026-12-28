// Explicit paid, bounded synthetic probe. No account data, chat history,
// database access, external tools, fallback retries or Instagram calls.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import OpenAI from 'openai';
import { botModel } from '../src/planner/ai';
import { estimateUsage, kimiUsage } from '../src/server/ai-usage';
import { createBotAI } from '../src/server/bot-ai';
import { kimiChat } from '../src/server/kimi-chat';
process.env.IGBOT_BENCHMARK = '1';
type Route = 'kimi' | 'astra';
const stat = () => ({
  started: 0,
  valid: 0,
  throttled: 0,
  quota: 0,
  failed: 0,
  wrong: 0,
  unknownCost: 0,
  usd: 0,
  ms: [] as number[],
});
const stats = { kimi: stat(), astra: stat() };
const prompt = [
  ['what is cioppino?', /seafood|fish|shellfish/i],
  ['what do puffins eat?', /fish|eel|herring|crustacean/i],
  ['what is a capybara?', /rodent/i],
  ['what is photosynthesis?', /light|sun/i],
] as const;
async function main() {
  assert(process.argv.length === 3 && process.argv[2] === '--paid-synthetic');
  assert(process.env.APPROVED_SCOPE === 'bot' && process.env.HUGO_KIMI_ENABLED === '1');
  assert(process.env.OPENAI_API_KEY && process.env.OPENROUTER_API_KEY);
  assert.equal(botModel(), 'gpt-6.3-astra');
  const start = performance.now();
  let peak = 0,
    busy = 0,
    missed = 0;
  const sample = async (route: Route, n: number) => {
    const s = stats[route],
      now = performance.now();
    ++s.started;
    peak = Math.max(peak, ++busy);
    try {
      let called = false;
      const dispatch = async (url: RequestInfo | URL, init?: RequestInit) => {
        assert(!called);
        called = true;
        assert.equal(
          String(url),
          route === 'kimi'
            ? 'https://openrouter.ai/api/v1/chat/completions'
            : 'https://api.openai.com/v1/responses',
        );
        const body = JSON.parse(String(init?.body));
        assert(!body.tools);
        assert.equal(body.model, route === 'kimi' ? 'moonshotai/kimi-k3.2-flash' : botModel());
        const r = await fetch(url, init);
        if (r.status === 429) {
          ++s.throttled;
          const data = await r
            .clone()
            .json()
            .catch(() => null);
          if (
            data?.error?.type === 'insufficient_quota' ||
            ['insufficient_quota', 'api_key_spend_limit_exceeded'].includes(data?.error?.code)
          )
            ++s.quota;
        }
        assert(r.ok);
        const data = await r.clone().json();
        const usage = route === 'kimi' ? kimiUsage(data.usage) : estimateUsage(data);
        if (usage.usd === null) ++s.unknownCost;
        else s.usd += usage.usd;
        return r;
      };
      let valid = false;
      if (route === 'kimi') {
        const [q, re] = prompt[n % prompt.length];
        const answer = await kimiChat(process.env.OPENROUTER_API_KEY!, dispatch)(q);
        assert(answer);
        valid = re.test(answer);
      } else {
        const client = new OpenAI({ maxRetries: 0, timeout: 12000, fetch: dispatch });
        const ai = createBotAI(client, undefined, async () => {
          throw Error('unexpected route');
        });
        const now = '2027-01-04T19:00:00.000Z';
        const decision = await ai.decide({
          handle: 'hugo',
          timeZone: 'America/Vancouver',
          now,
          addressed: false,
          history: [
            `Let’s play ${['tennis', 'basketball', 'soccer'][n % 3]} on Friday at 7pm?`,
            'yes, I’m in!',
          ].map((text, i) => ({
            text,
            id: String(i),
            senderId: 'synthetic' + i,
            at: new Date(Date.parse(now) - (2 - i) * 1000).toISOString(),
          })),
        });
        valid =
          decision.kind === 'plan' && decision.proposer === 0 && decision.localStart === '2027-01-08T19:00';
      }
      assert(called);
      if (valid) ++s.valid;
      else ++s.wrong;
    } catch {
      ++s.failed;
    } finally {
      --busy;
      s.ms.push(Math.round(performance.now() - now));
    }
  };
  // One minute at 2 routine calls and one plan decision per second. Never
  // catch up in a burst after a stall. Stop on quota or repeated failures.
  const jobs: Promise<void>[] = [];
  for (let i = 0; i < 180; i++) {
    const due = start + (i * 1000) / 3;
    await sleep(Math.max(0, due - performance.now()));
    if (stats.astra.usd + stats.kimi.usd >= 1) break;
    const health = stats[i % 3 === 0 ? 'astra' : 'kimi'];
    if (health.throttled || health.failed >= 4 || health.unknownCost >= 3) continue;
    if (busy >= 12 || performance.now() - due > 500) {
      ++missed;
      continue;
    }
    jobs.push(sample(i % 3 === 0 ? 'astra' : 'kimi', i));
  }
  await Promise.all(jobs);
  const summary = ({ ms, ...s }: ReturnType<typeof stat>) => {
    ms.sort((a, b) => a - b);
    return {
      ...s,
      usd: +s.usd.toFixed(6),
      p50: ms[Math.ceil(ms.length * 0.5) - 1],
      p95: ms[Math.ceil(ms.length * 0.95) - 1],
      max: ms.at(-1),
    };
  };
  console.log(
    JSON.stringify({
      elapsedMs: Math.ceil(performance.now() - start),
      missed,
      peak,
      kimi: summary(stats.kimi),
      astra: summary(stats.astra),
    }),
  );
  if (missed || stats.astra.valid !== 60 || stats.kimi.valid !== 120) process.exitCode = 1;
}
main().catch(() => {
  console.error('Check synthetic command and both model configurations.');
  process.exitCode = 1;
});
