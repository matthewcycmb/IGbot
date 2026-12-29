// Explicit paid, bounded synthetic probe. No account data, chat history,
// database access, external tools or Instagram calls. --routed exercises
// the real single fallback, with independent model budgets.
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
async function routedProbe(mixed: boolean) {
  const count = mixed ? 1440 : 720;
  const maxAstra = mixed ? 46 : 15;
  const luna = stat();
  if (mixed) process.env.HUGO_LUNA_FACTS = '1';
  const start = performance.now();
  let valid = 0,
    failed = 0,
    skipped = 0,
    peak = 0,
    busy = 0,
    modelTimeouts = 0;
  const times: number[] = [];
  let maxScheduleLagMs = 0,
    late = 0;
  const dispatch = (route: Route) => async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(
      String(url),
      route === 'kimi'
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : 'https://api.openai.com/v1/responses',
    );
    const body = JSON.parse(String(init?.body));
    assert(!body.tools);
    const compact = mixed && route === 'astra' && body.model === 'gpt-6-luna';
    const s = compact ? luna : stats[route];
    assert.equal(
      body.model,
      route === 'kimi' ? 'moonshotai/kimi-k3.2-flash' : compact ? 'gpt-6-luna' : botModel(),
    );
    assert(
      !s.throttled && !s.unknownCost && s.started < (route === 'kimi' ? count : compact ? 240 : maxAstra),
    );
    s.started++;
    const began = performance.now();
    let r: Response;
    try {
      r = await fetch(url, { ...init, redirect: 'error' });
    } catch (e) {
      s.failed++;
      if ((e as Error).name === 'TimeoutError') modelTimeouts++;
      throw e;
    }
    if ([402, 429].includes(r.status)) s.throttled++;
    if (!r.ok) {
      s.failed++;
      throw Error('provider failed');
    }
    const data = await r.clone().json();
    const usage = route === 'kimi' ? kimiUsage(data.usage) : estimateUsage(data);
    if (usage.usd === null) s.unknownCost++;
    else s.usd += usage.usd;
    s.ms.push(Math.round(performance.now() - began));
    return r;
  };
  const client = new OpenAI({ maxRetries: 0, timeout: 10000, fetch: dispatch('astra') });
  const ai = createBotAI(client, undefined, kimiChat(process.env.OPENROUTER_API_KEY!, dispatch('kimi')));
  const sample = async (i: number) => {
    const begin = performance.now();
    peak = Math.max(peak, ++busy);
    try {
      const plan = mixed && i % 60 === 1;
      const follow = mixed && i % 6 === 0;
      const [q, expected] = prompt[i % prompt.length];
      const now = '2027-01-04T19:00:00.000Z';
      const question = { id: 'synthetic', senderId: 'synthetic', text: q, at: now };
      const result = await ai.decide({
        handle: 'hugo',
        addressed: !plan,
        direct: !plan,
        metaDirect: !plan,
        now,
        timeZone: 'America/Vancouver',
        history: plan
          ? [
              { ...question, id: 'plan', text: 'Let’s play tennis on Friday at 7pm?' },
              { ...question, senderId: 'friend', text: 'yes, I’m in!' },
            ]
          : follow
            ? [
                { ...question, id: 'first', text: 'what is a pangolin?' },
                {
                  ...question,
                  id: 'second',
                  replyTo: 'first',
                  senderId: 'owner',
                  text: 'Pangolins are mammals covered in scales.',
                },
                { ...question, text: 'what do they eat? keep it short' },
              ]
            : [
                {
                  ...question,
                  text:
                    (mixed && i % 5 === 0 && i % 4 !== 1 ? 'yo ' : '') + q + (i % 2 ? ' one line pls' : ''),
                },
              ],
      });
      if (plan)
        assert(result.kind === 'plan' && result.proposer === 0 && result.localStart === '2027-01-08T19:00');
      else assert(result.kind === 'answer' && (follow ? /ants|termites/i : expected).test(result.text));
      valid++;
    } catch {
      failed++;
    } finally {
      busy--;
      times.push(Math.round(performance.now() - begin));
    }
  };
  const jobs: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    const due = start + (i * 120000) / count;
    await sleep(Math.max(0, due - performance.now()));
    if (
      failed >= 3 ||
      stats.astra.started >= maxAstra ||
      stats.kimi.failed > (mixed ? 21 : 15) ||
      stats.astra.usd + stats.kimi.usd + luna.usd >= (mixed ? 0.9 : 0.55) ||
      luna.throttled ||
      luna.unknownCost ||
      Object.values(stats).some((s) => s.throttled || s.unknownCost)
    )
      break;
    // Keep a delayed tick in the workload. Bound catch-up to one second
    // and report scheduling lag separately from provider response time.
    const lag = Math.max(0, Math.ceil(performance.now() - due));
    if (lag > 165) late++;
    maxScheduleLagMs = Math.max(maxScheduleLagMs, lag);
    if (busy >= (mixed ? 28 : 16) || lag > 1000) {
      skipped++;
      continue;
    }
    jobs.push(sample(i));
  }
  await Promise.all(jobs);
  times.sort((a, b) => a - b);
  const counts = ({ started, throttled, unknownCost, usd, failed, ms }: ReturnType<typeof stat>) => ({
    started,
    throttled,
    unknownCost,
    usd: +usd.toFixed(6),
    failed,
    p95SuccessMs: ms.sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1],
  });
  console.log(
    JSON.stringify({
      routed: true,
      target: count,
      ...(mixed && { mixed: true, luna: counts(luna) }),
      elapsedMs: Math.ceil(performance.now() - start),
      peak,
      valid,
      failed,
      skipped,
      late,
      maxScheduleLagMs,
      modelTimeouts,
      p50: times[Math.ceil(times.length * 0.5) - 1],
      p95: times[Math.ceil(times.length * 0.95) - 1],
      max: times.at(-1),
      kimi: counts(stats.kimi),
      astra: counts(stats.astra),
    }),
  );
  if (
    valid !== count ||
    stats.kimi.started !== (mixed ? 1176 : 720) ||
    (mixed && (luna.started !== 240 || luna.unknownCost || luna.throttled)) ||
    Object.values(stats).some((s) => s.throttled || s.unknownCost)
  )
    process.exitCode = 1;
}
async function main() {
  const sustained = process.argv[3] === '--sustained';
  const mixed = sustained && process.argv[4] === '--mixed';
  const routed = mixed || (sustained && process.argv[4] === '--routed');
  assert(process.argv.length === (routed ? 5 : sustained ? 4 : 3) && process.argv[2] === '--paid-synthetic');
  assert(process.env.APPROVED_SCOPE === 'bot' && process.env.HUGO_KIMI_ENABLED === '1');
  assert(process.env.OPENAI_API_KEY && process.env.OPENROUTER_API_KEY);
  assert.equal(botModel(), 'gpt-6.3-astra');
  if (sustained) {
    // Do not log balances, key labels or provider payloads in deployment logs.
    const read = async (path: 'key' | 'credits') => {
      const r = await fetch('https://openrouter.ai/api/v1/' + path, {
        headers: { Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return;
      return (await r.json()).data;
    };
    const key = await read('key');
    assert(key && (key.limit === null || key.limit_remaining >= 1), 'Insufficient Kimi key balance');
    const account = await read('credits');
    const available = account ? account.total_credits - account.total_usage : null;
    if (available !== null) assert(available >= 1);
    const headroom = Math.min(available ?? Infinity, key.limit_remaining ?? Infinity);
    console.log(
      JSON.stringify({
        keyChecked: true,
        accountChecked: !!account,
        kimiAtLeastFiveDollars: Number.isFinite(headroom) ? headroom >= 5 : null,
        kimiAtLeastTwoDollars: Number.isFinite(headroom) ? headroom >= 2 : null,
      }),
    );
  }
  if (routed) return routedProbe(mixed);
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
  // The two-minute ramp keeps the same 60 paid Astra decisions. Test
  // synthetic chat throughput independently of any live Instagram inbox.
  const jobs: Promise<void>[] = [];
  const seconds = sustained ? 120 : 60;
  const ramp = sustained ? [3, 6, 9] : [2];
  let target = 0;
  for (let t = 0; t < seconds; t++) {
    const routine = ramp[Math.floor((t * ramp.length) / seconds)];
    const plan = !sustained || t % 2 === 0;
    target += routine;
    const count = routine + Number(plan);
    for (let j = 0; j < count; j++) {
      const due = start + (t + j / count) * 1000;
      await sleep(Math.max(0, due - performance.now()));
      const route = plan && !j ? 'astra' : 'kimi';
      const health = stats[route];
      if (
        stats.astra.usd + stats.kimi.usd >= (sustained ? 1.15 : 1) ||
        health.throttled ||
        health.failed >= 4 ||
        health.unknownCost ||
        busy >= (sustained ? 20 : 12) ||
        performance.now() - due > 1000 / count
      ) {
        ++missed;
        continue;
      }
      jobs.push(sample(route, health.started));
    }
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
      seconds,
      routinePerSecond: ramp,
      target,
      elapsedMs: Math.ceil(performance.now() - start),
      missed,
      peak,
      kimi: summary(stats.kimi),
      astra: summary(stats.astra),
    }),
  );
  if (missed || stats.astra.valid !== 60 || stats.kimi.valid !== target) process.exitCode = 1;
}
main().catch(() => {
  console.error('Check synthetic command and both model configurations.');
  process.exitCode = 1;
});
