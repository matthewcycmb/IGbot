import type { Response } from 'openai/resources/responses/responses';

// OpenRouter Chat Completions reports the final charge directly. Cached and
// reasoning tokens are already included. Never add upstream charges again.
// https://openrouter.ai/docs/cookbook/administration/usage-accounting
export function kimiUsage(usage: unknown) {
  const field = (key: string): unknown =>
    usage && typeof usage === 'object' && !Array.isArray(usage)
      ? Object.getOwnPropertyDescriptor(usage, key)?.value
      : undefined;
  const tokens = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const cost = field('cost');
  return {
    input: tokens(field('prompt_tokens')),
    output: tokens(field('completion_tokens')),
    searches: 0,
    // The ledger holds numeric(20,10). A real zero is distinct from an
    // unknown price, which must increment the unpriced counter.
    usd: typeof cost === 'number' && cost >= 0 && cost < 1e10 ? cost : null,
  };
}

// USD list prices checked Dec 27, 2026. No messages, user IDs or raw API responses retained.
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/guides/prompt-caching
function ratesPerMillion(model: string) {
  if (/^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/.test(model))
    return { input: 8, cached: 0.4, write30m: 10, write12h: 20, output: 40, flex: false };
  if (/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(model))
    return { input: 0.1, cached: 0.01, write30m: 0.125, write12h: 0.25, output: 0.5, flex: true };
}

export function estimateUsage(result: Response) {
  const usage = result.usage;
  const details = usage?.input_tokens_details;
  const input = usage?.input_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  const cached = details?.cached_tokens ?? 0;
  const writes = details?.cache_write_tokens ?? 0;
  const split = details?.cache_write_tokens_details;
  // IGbot uses the default 30m TTL when the API omits the split.
  const twelve = split?.ttl_12h_tokens ?? 0;
  const thirty = split?.ttl_30m_tokens ?? writes - twelve;
  const ordinary = input - cached - writes;
  // Hosted-tool usage excludes discounts and open_page/find_in_page actions.
  // Older responses may omit it. In that case estimate from search actions.
  const searches =
    result.tool_usage?.web_search?.num_requests ??
    result.output.filter((o) => o.type === 'web_search_call' && o.action?.type === 'search').length;
  const counts = { searches, input, output, cached, writes };
  const tier = result.service_tier ?? 'default';
  const price = ratesPerMillion(result.model);
  const multipliers: Partial<Record<NonNullable<Response['service_tier']>, number>> = {
    default: 1,
    auto: 1,
    fast: 2,
    flex: price?.flex ? 0.5 : undefined,
  };
  const multiplier = multipliers[tier];
  if (
    !usage ||
    !price ||
    typeof multiplier !== 'number' ||
    ![usage.input_tokens, usage.output_tokens, ordinary, cached, writes, thirty, twelve, searches].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    twelve + thirty !== writes
  )
    return { ...counts, usd: null };

  // The full input, including cache hits, determines the rate for the request.
  // Output includes reasoning. Search content is already included in input.
  const long = input > 272_000;
  const inputCost =
    (ordinary * price.input + cached * price.cached + thirty * price.write30m + twelve * price.write12h) *
    (long ? 2 : 1);
  const outputCost = output * price.output * (long ? 1.5 : 1);
  return { ...counts, usd: ((inputCost + outputCost) * multiplier) / 1_000_000 + searches * 0.01 };
}
