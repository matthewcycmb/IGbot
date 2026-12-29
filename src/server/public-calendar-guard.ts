import type { Page, Response as BrowserResponse } from 'playwright';
import { controlDb } from './db';

const maximum = 24 * 60 * 60 * 1000;
export function retryDelayMs(value?: string, now = Date.now()) {
  const raw = value?.trim() ?? '';
  const delay = /^\d+$/.test(raw)
    ? Number(raw) * 1000
    : /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(raw)
      ? Date.parse(raw) - now
      : NaN;
  return Number.isNaN(delay) ? 60000 : Math.min(maximum, Math.max(1000, delay));
}

// One operator limit covers all shop subdomains and the widget's JSON endpoint.
// Inputs come only from reviewed, static URLs. No private chat or profile keys.
export const setmoreProvider = 'setmore.com';
export function calendarProvider(url: string) {
  const host = new URL(url).hostname;
  return host.endsWith('.' + setmoreProvider) ? setmoreProvider : host;
}

export class PublicCalendarCooldown {
  private readonly holds = new Map<string, number>();

  private retain(provider: string, until: number) {
    this.holds.set(provider, Math.max(this.holds.get(provider) ?? 0, until));
  }
  paused(provider: string) {
    const until = this.holds.get(provider);
    if (until && until > Date.now()) return true;
    this.holds.delete(provider);
    return false;
  }
  // Use the existing retry ledger, which is shared by workers and pruned by
  // maintenance. Local checks without a configured database run in memory.
  async blocked(provider: string) {
    if (this.paused(provider)) return true;
    if (!process.env.DATABASE_URL) return process.env.HUGO_CLOUD === '1';
    try {
      const { rows } = await controlDb().query<{ retry_at: Date }>(
        'SELECT retry_at FROM bot_history_limits WHERE account_key=$1 AND retry_at>clock_timestamp()',
        ['calendar:' + provider],
      );
      if (rows[0]) this.retain(provider, +rows[0].retry_at);
      return this.paused(provider);
    } catch {
      return true;
    }
  }
  async limit(provider: string, value?: string) {
    const now = Date.now();
    const until = now + retryDelayMs(value, now);
    this.retain(provider, until);
    if (!process.env.DATABASE_URL) return;
    try {
      await controlDb().query(
        `INSERT INTO bot_history_limits(account_key,retry_at) VALUES ($1,$2)
         ON CONFLICT (account_key) DO UPDATE
         SET retry_at=greatest(bot_history_limits.retry_at,EXCLUDED.retry_at)`,
        ['calendar:' + provider, new Date(until)],
      );
    } catch {
      // Keep the local hold even if the control database is unavailable.
    }
  }
}
export const calendarCooldown = new PublicCalendarCooldown();
export class CalendarLimited extends Error {
  constructor() {
    super('Public calendar temporarily unavailable.');
  }
}

// Catch both navigation 429s and asynchronous GetSlots responses immediately.
// An interrupted read never returns a partial list of slots.
export async function watchCalendar<T>(page: Page, read: () => Promise<T>) {
  if (calendarCooldown.paused(setmoreProvider)) throw new CalendarLimited();
  const stop = Promise.withResolvers<never>();
  let hold: Promise<void> | undefined;
  const onResponse = (r: BrowserResponse) => {
    if (r.status() !== 429 || calendarProvider(r.url()) !== setmoreProvider || hold) return;
    hold = calendarCooldown.limit(setmoreProvider, r.headers()['retry-after']);
    stop.reject(new CalendarLimited());
  };
  page.on?.('response', onResponse);
  try {
    return await Promise.race([stop.promise, read()]);
  } finally {
    page.off?.('response', onResponse);
    await hold;
  }
}

// In-flight public reads only. Slots are never retained after settlement, and
// private calendars, authenticated seller calls and checkout never join a job.
export class PublicCalendarReads<T extends object> {
  private readonly pending = new Map<string, Promise<T[]>>();
  batch(jobs: { key?: string; read: () => Promise<T[]> }[], reserve: (count: number) => Promise<number>) {
    const admission = Promise.withResolvers<number>();
    let requested = 0;
    const promises = jobs.map(({ key, read }) => {
      const other = key && this.pending.get(key);
      if (other) return other.then((rows) => rows.map((row) => ({ ...row })));
      const index = requested++;
      const job = admission.promise
        .then(async (count) => {
          if (!Number.isInteger(count) || count > requested || index >= count) throw new CalendarLimited();
          return read();
        })
        .finally(() => {
          if (key) this.pending.delete(key);
        });
      if (key) this.pending.set(key, job);
      return job.then((rows) => rows.map((row) => ({ ...row })));
    });
    if (requested) admission.resolve(Promise.resolve().then(() => reserve(requested)));
    return promises;
  }
}
