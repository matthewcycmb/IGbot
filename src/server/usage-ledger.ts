import type { Response } from 'openai/resources/responses/responses';
import { estimateUsage, kimiUsage } from './ai-usage';
import { scope } from './config';
import { db } from './db';

type Purpose = 'chat' | 'search' | 'request' | 'computer';
function recording() {
  return (
    scope() === 'bot' &&
    process.env.IGBOT_RECORD_USAGE === '1' &&
    !process.env.NODE_TEST_CONTEXT &&
    process.env.IGBOT_BENCHMARK !== '1'
  );
}

export function recordUsage(response: Response, purpose: Purpose) {
  if (recording() && response.usage) void write(response.model, purpose, estimateUsage(response));
}

export function recordKimiUsage(usage: unknown) {
  if (recording()) void write('moonshotai/kimi-k3.2-flash', 'chat', kimiUsage(usage));
}

// One anonymous counter per model and purpose per day. Billing never delays a reply.
async function write(model: string, purpose: Purpose, usage: ReturnType<typeof kimiUsage>) {
  try {
    await db().query(
      `INSERT INTO bot_model_usage AS u(day,model,purpose,calls,input_tokens,output_tokens,searches,estimated_usd,unpriced)
 VALUES ((now() at time zone 'America/Vancouver')::date,$1,$2,1,$3,$4,$5,$6,$7)
 ON CONFLICT(day,model,purpose) DO UPDATE SET calls=u.calls+1,input_tokens=u.input_tokens+excluded.input_tokens,
 output_tokens=u.output_tokens+excluded.output_tokens,searches=u.searches+excluded.searches,
 estimated_usd=u.estimated_usd+excluded.estimated_usd,unpriced=u.unpriced+excluded.unpriced`,
      [model, purpose, usage.input, usage.output, usage.searches, usage.usd ?? 0, Number(usage.usd === null)],
    );
  } catch {
    console.warn('AI usage counter unavailable.');
  }
}

export async function usageToday() {
  const { rows } = await db().query<{ calls: number; searches: number; usd: number; unpriced: number }>(
    `SELECT coalesce(sum(calls),0)::int AS calls,coalesce(sum(searches),0)::int AS searches,coalesce(sum(estimated_usd),0)::float AS usd,coalesce(sum(unpriced),0)::int AS unpriced FROM bot_model_usage WHERE day=(now() at time zone 'America/Vancouver')::date`,
  );
  return rows[0];
}
