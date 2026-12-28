import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Response } from 'openai/resources/responses/responses';
import { estimateUsage, kimiUsage } from '../src/server/ai-usage';
import { recordKimiUsage, recordUsage } from '../src/server/usage-ledger';

function sample() {
  return {
    model: 'gpt-6-luna-2026-12-01',
    usage: {
      input_tokens: 12000,
      input_tokens_details: {
        cached_tokens: 4000,
        cache_write_tokens: 7000,
        cache_write_tokens_details: { ttl_30m_tokens: 3000, ttl_12h_tokens: 4000 },
      },
      output_tokens: 100,
      output_tokens_details: { reasoning_tokens: 20 },
      total_tokens: 12100,
    },
    output: [
      { type: 'web_search_call', action: { type: 'search' } },
      { type: 'message' },
      { type: 'web_search_call', action: { type: 'open_page' } },
      { type: 'web_search_call', action: { type: 'find_in_page' } },
      { type: 'web_search_call', action: { type: 'search' } },
    ],
  } as Response;
}

test('count search calls and bill each category of input and output once', () => {
  const item = sample();
  const { usd, ...tally } = estimateUsage(item);
  assert.deepEqual(tally, { input: 12000, cached: 4000, writes: 7000, output: 100, searches: 2 });
  assert.equal(usd?.toFixed(9), '0.021565000');
  item.service_tier = 'fast';
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.023130000');
});

test('Astra uses its own cache rates, includes reasoning once and keeps the search fee flat', () => {
  const item = sample();
  item.model = 'gpt-6.3-astra';
  // 1,000 normal inputs, 4,000 reads, 3,000 short writes, 4,000 long writes,
  // 100 outputs (including 20 reasoning tokens), and two searches.
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.143600000');
  item.service_tier = 'fast';
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.267200000');
  item.service_tier = 'default';
  item.tool_usage = { web_search: { num_requests: 0 } } as Response.ToolUsage;
  delete item.usage!.input_tokens_details.cache_write_tokens_details;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.083600000');
});

test('Astra snapshots include cache hits when determining long-context rates', () => {
  const item = sample();
  item.model = 'gpt-6.3-astra-2026-12-01';
  item.output = [];
  item.usage!.input_tokens = 272000;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '2.203600000');
  item.usage!.input_tokens++;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '4.405216000');
});

test('unsupported Astra variants and tiers stay unpriced while Luna supports Flex', () => {
  const item = sample();
  item.service_tier = 'flex';
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.020782500');
  item.model = 'gpt-6.3-astra';
  assert.equal(estimateUsage(item).usd, null);
  item.service_tier = 'ultrafast';
  assert.equal(estimateUsage(item).usd, null);
  item.service_tier = 'default';
  for (const model of ['gpt-6.3-astra-preview', 'gpt-6.2-astra', 'gpt-6x3-astra'])
    assert.equal(estimateUsage({ ...item, model }).usd, null);
});

test('prefer provider billable web requests, including zero, over observed search actions', () => {
  const item = sample();
  item.tool_usage = { web_search: { num_requests: 1 } } as Response.ToolUsage;
  assert.equal(estimateUsage(item).searches, 1);
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.011565000');
  item.tool_usage.web_search.num_requests = 0;
  assert.equal(estimateUsage(item).searches, 0);
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.001565000');
  item.tool_usage.web_search.num_requests = -1;
  assert.equal(estimateUsage(item).usd, null);
});

test('default cache writes and whole-request long pricing respect the context cutoff', () => {
  const item = sample();
  item.output = [];
  item.model = 'gpt-6-luna';
  delete item.usage!.input_tokens_details.cache_write_tokens_details;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.001065000');
  item.usage!.input_tokens_details = { cached_tokens: 0, cache_write_tokens: 0 };
  item.usage!.input_tokens = 272000;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.027250000');
  item.usage!.input_tokens++;
  assert.equal(estimateUsage(item).usd?.toFixed(9), '0.054475200');
});

test('missing usage, unsupported prices and inconsistent counters remain unpriced', () => {
  assert.equal(estimateUsage({ ...sample(), usage: undefined }).usd, null);
  assert.equal(estimateUsage({ ...sample(), model: 'gpt-6-luna-other' }).usd, null);
  assert.equal(estimateUsage({ ...sample(), service_tier: 'priority' }).usd, null);
  const item = sample();
  item.usage!.input_tokens_details.cache_write_tokens_details!.ttl_12h_tokens++;
  assert.equal(estimateUsage(item).usd, null);
  item.usage!.input_tokens_details.cache_write_tokens++;
  item.usage!.input_tokens = 100;
  assert.equal(estimateUsage(item).usd, null);
});

test('Kimi uses the OpenRouter chat charge once, including cached prompts and reasoning', () => {
  const usage = {
    cost: 0.0000315842,
    prompt_tokens: 1240,
    completion_tokens: 80,
    total_tokens: 1320,
    prompt_tokens_details: { cached_tokens: 1200 },
    completion_tokens_details: { reasoning_tokens: 12 },
    cost_details: { upstream_inference_cost: 1 },
  };
  assert.deepEqual(kimiUsage(usage), { input: 1240, output: 80, searches: 0, usd: 0.0000315842 });
  assert.equal(kimiUsage({ ...usage, cost: 0 }).usd, 0);
});

test('unknown charges stay unpriced and invalid Kimi counters never reach SQL', () => {
  for (const cost of [undefined, null, -1, Infinity, NaN, 1e10, '0.1', false, {}, []]) {
    assert.deepEqual(kimiUsage({ cost, prompt_tokens: 17, completion_tokens: 5 }), {
      input: 17,
      output: 5,
      searches: 0,
      usd: null,
    });
  }
  const empty = { input: 0, output: 0, searches: 0, usd: null };
  for (const usage of [
    undefined,
    null,
    true,
    [],
    'data',
    Object.create({ cost: 10 }),
    {
      get cost() {
        throw Error();
      },
    },
  ])
    assert.deepEqual(kimiUsage(usage), empty);
  for (const tokens of ['4', -1, 0.2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, [], {}]) {
    assert.deepEqual(kimiUsage({ prompt_tokens: tokens, completion_tokens: tokens, cost: 0.001 }), {
      ...empty,
      usd: 0.001,
    });
  }
});

test('only anonymous Kimi chat counters are queued, respecting the existing opt-outs', (t) => {
  const globals = globalThis as typeof globalThis & { igbotPool?: unknown };
  const previous = globals.igbotPool;
  const env = process.env;
  t.after(() => {
    process.env = env;
    if (previous === undefined) delete globals.igbotPool;
    else globals.igbotPool = previous;
  });
  const writes: unknown[][] = [];
  globals.igbotPool = {
    query: async (_: string, values: unknown[]) => {
      writes.push(values);
    },
  };
  process.env = { NODE_ENV: 'test', APPROVED_SCOPE: 'bot', IGBOT_RECORD_USAGE: '1', DATABASE_URL: 'stub' };
  const enabled = process.env;
  for (const disabled of [
    { APPROVED_SCOPE: 'inbox' },
    { IGBOT_RECORD_USAGE: '0' },
    { IGBOT_BENCHMARK: '1' },
    { NODE_TEST_CONTEXT: 'child-v8' },
  ]) {
    process.env = { ...enabled, ...disabled };
    recordKimiUsage({ cost: 1 });
  }
  assert.deepEqual(writes, []);
  process.env = enabled;
  const metadata = { model: 'untrusted', prompt: 'private', prompt_tokens: 240, completion_tokens: 12 };
  assert.equal(recordKimiUsage({ ...metadata, cost: 0.00025 }), undefined);
  recordKimiUsage(metadata);
  recordKimiUsage(undefined);
  recordKimiUsage({ ...metadata, cost: 0 });
  recordUsage(sample(), 'search');
  assert.deepEqual(writes, [
    ['moonshotai/kimi-k3.2-flash', 'chat', 240, 12, 0, 0.00025, 0],
    ['moonshotai/kimi-k3.2-flash', 'chat', 240, 12, 0, 0, 1],
    ['moonshotai/kimi-k3.2-flash', 'chat', 0, 0, 0, 0, 1],
    ['moonshotai/kimi-k3.2-flash', 'chat', 240, 12, 0, 0, 0],
    ['gpt-6-luna-2026-12-01', 'search', 12000, 100, 2, estimateUsage(sample()).usd, 0],
  ]);
});
