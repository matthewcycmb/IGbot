import { CapacityHeld, ProviderError, Unipile, type ProviderRoute } from '../provider';
import { mac, scope } from './config';
import { controlDb } from './db';
import { enforcePause } from './enforcement';
import { ProviderRestriction, quotaHeaders, trackProviderRequest } from './provider-usage';

export async function historyRetryAt(accountId: string) {
  if (scope() !== 'bot') return;
  const { rows } = await controlDb().query<{ retry_at: Date }>(
    'SELECT retry_at FROM bot_history_limits WHERE account_key=$1 AND retry_at>clock_timestamp()',
    [mac('history-limit', accountId)],
  );
  return rows[0]?.retry_at;
}

export async function historyUsage(accountId: string, directory = false) {
  if (scope() !== 'bot') return;
  const { rows } = await controlDb().query<{
    allowance: number;
    remaining: number;
    reset_at: Date;
    checked_at: Date;
  }>(
    'SELECT allowance,remaining,reset_at,checked_at FROM bot_history_usage WHERE account_key=$1 AND reset_at>clock_timestamp()',
    [mac(directory ? 'directory-limit' : 'history-limit', accountId)],
  );
  const q = rows[0];
  if (q)
    return {
      allowance: q.allowance,
      remaining: q.remaining,
      resetAt: q.reset_at.toISOString(),
      checkedAt: q.checked_at.toISOString(),
    };
}

export class Instagram extends Unipile {
  constructor(key: string) {
    super(key);
    // The pilot's Instagram history endpoint returns 501 for "after",
    // consuming one request. The base client still applies the exact cutoff
    // locally to the same bounded page, including on first use and restarts.
    if (scope() === 'bot') this.supportsAfter = false;
  }

  protected override providerFetch(
    route: ProviderRoute,
    accountId: string | undefined,
    dispatch: () => Promise<Response>,
    chatId?: string,
  ) {
    return scope() === 'bot' ? trackProviderRequest(route, accountId, dispatch, chatId) : dispatch();
  }

  override async account(accountId: string) {
    const account = await super.account(accountId);
    if (account.restriction && scope() === 'bot') await enforcePause(accountId, 'account_locked');
    return account;
  }

  protected override async onHistoryHeaders(accountId: string, headers: Headers, directory = false) {
    if (scope() !== 'bot') return;
    const quota = quotaHeaders(headers);
    if (!quota) return;
    const { allowance, remaining, seconds } = quota;
    await controlDb().query(
      `INSERT INTO bot_history_usage(account_key,allowance,remaining,reset_at)
       VALUES ($1,$2,$3,clock_timestamp()+$4 * interval '1 second')
       ON CONFLICT(account_key) DO UPDATE
       SET allowance=EXCLUDED.allowance,remaining=EXCLUDED.remaining,
           reset_at=EXCLUDED.reset_at,checked_at=EXCLUDED.checked_at`,
      [mac(directory ? 'directory-limit' : 'history-limit', accountId), allowance, remaining, seconds],
    );
  }

  override async messages(accountId: string, chatId: string, after?: Date) {
    if (scope() !== 'bot') return super.messages(accountId, chatId, after);
    const until = await historyRetryAt(accountId);
    if (until) throw new ProviderError(429, Math.max(1, Math.ceil((+until - Date.now()) / 1000)));
    try {
      return await super.messages(accountId, chatId, after);
    } catch (error) {
      if (error instanceof CapacityHeld || error instanceof ProviderRestriction) throw error;
      if (error instanceof ProviderError && error.status === 429) {
        // Persist independently of the calling transaction. Verifying a
        // booking can fail and roll back while this limit still applies.
        await controlDb().query(
          `INSERT INTO bot_history_limits(account_key,retry_at)
           VALUES ($1,clock_timestamp()+$2 * interval '1 second')
           ON CONFLICT (account_key) DO UPDATE
           SET retry_at=GREATEST(bot_history_limits.retry_at,EXCLUDED.retry_at)`,
          [mac('history-limit', accountId), error.retryAfter ?? 3600],
        );
      }
      throw error;
    }
  }
}
