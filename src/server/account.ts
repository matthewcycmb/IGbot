import { enforcementStatus } from './enforcement';
import { metaStatus } from './meta-routing';
import { providerUsage, withEnforcementReview } from './provider-usage';
import { catalogNames } from './catalog-tools';
import { botActivity, workerFresh } from './hugo-monitor';
import { taskReports } from './task-reports';
import { pendingSupport, resolveSupport } from './support';
import { botModel } from '../planner/ai';
import { z } from 'zod';
import { type Unipile, ProviderError } from '../provider';
import {
  db,
  owner,
  transaction,
  clearData,
  retainStops,
  configureDirectMessages,
  mute,
  allowed,
  type Thread,
  type Owner,
  type Delivery,
} from './db';
import { origin, scope, botHandle, directMessages, ready, mac, token, PublicError } from './config';
import { googleStatus } from './google';
import { reminderText, reminderTime } from '../planner';
import { onCalendar, save } from './process';
import { current, deliveryText } from './deliver';
import { addThread } from './inbox';
import { toolAvailable } from './tool-connectors';
import { createActionProvider } from './action-provider';
import { actionCards } from './bot-actions';
import { historyRetryAt, historyUsage } from './instagram';
import type { MetaStatus, PlanCard, SetupState } from '../shared';
import { createCalendar, type CalendarEntry } from '../calendar';

export const id = z.string().min(1).max(512);
const givenName = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{M}'’-]{1,30}$/u);
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('resolve-support'), reference: z.string().regex(/^[0-9a-f]{16}$/) }),
  z.strictObject({
    action: z.literal('connect'),
    handle: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(?!.*\.\.)[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/)
      .optional(),
    inbox: z.boolean().optional(),
    restoreOnly: z.literal(true).optional(),
    name: givenName.optional(),
    method: z.enum(['hosted', 'unilogin', 'pair', 'handoff']).optional(),
    timezone: z
      .string()
      .min(1)
      .max(100)
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      }),
    consent: z.literal(true),
  }),
  z.object({ action: z.literal('cancel-handoff') }),
  z.strictObject({ action: z.literal('style'), style: z.number().int().min(1).max(5) }),
  z.object({ action: z.literal('select'), chatId: id, consent: z.literal(true), name: givenName.optional() }),
  z.object({ action: z.literal('inbox'), consent: z.literal(true) }),
  z.strictObject({ action: z.literal('resume-reviewed'), incident: z.string().uuid() }),
  z.object({ action: z.literal('pause'), paused: z.boolean() }),
  z.object({ action: z.literal('mute'), chatId: id }),
  z.object({ action: z.literal('unmute'), chatId: id }),
  z.object({ action: z.literal('calendar'), enabled: z.boolean() }),
  z.object({ action: z.literal('delete') }),
  z.object({ action: z.literal('dismiss'), chatId: id, planId: id }),
  z.object({ action: z.literal('activate'), chatId: id, planId: id }),
]);

export async function callback(session: string, state: string, account: string) {
  if (scope() !== 'bot' || !id.safeParse(account).success || !account.trim() || !state) return false;
  const res = await db().query(
    `UPDATE auth_attempt SET callback_id=$3 WHERE state=$1 AND session_id=$2
    AND NOT handoff AND expires_at>now() AND callback_id IS NULL AND (expected_id IS NULL OR expected_id=$3)`,
    [state, session, account],
  );
  return !!res.rowCount;
}

export async function finishLink(session: string, api: Unipile) {
  // Hosted auth can successfully link an account and emit its signed event
  // even if the final redirect fails. After a short grace period, the original
  // authenticated browser can return directly. Never trust callback data alone.
  const pending = (
    await db().query(
      `SELECT * FROM auth_attempt WHERE session_id=$1 AND expires_at>now()
       AND (callback_id IS NOT NULL OR (signed_id IS NOT NULL AND (handoff OR expires_at < now()+interval '9 minutes 45 seconds')))`,
      [session],
    )
  ).rows[0];
  // Never complete a hosted login in personal mode or a personal approval in bot mode.
  if (!pending || pending.handoff !== (scope() !== 'bot')) return false;
  if (!pending.signed_id) return true;
  if (pending.callback_id && pending.callback_id !== pending.signed_id) return true;
  const acct = await api.account(pending.signed_id);
  if (scope() === 'bot' && acct.userId === process.env.BOT_EXCLUDED_USER)
    throw new PublicError('Choose a separate bot profile. Your personal account is already in use.', 403);
  if (!acct.active)
    throw new PublicError('Instagram needs another verification step. Reconnect to continue.');
  await transaction(async (c) => {
    const org = await owner(c, true);
    const attempt = await c.query(
      `DELETE FROM auth_attempt WHERE state=$1 AND session_id=$2 AND expires_at>now()
        AND signed_id=$3 AND (callback_id IS NULL OR callback_id=$3)`,
      [pending.state, session, acct.id],
    );
    if (!attempt.rowCount) return;
    if (org.account_id !== pending.expected_id || (org.self_id && org.self_id !== acct.userId))
      throw new PublicError('Account mismatch. Reconnect your original account.', 403);
    // Prefer an explicit name. Do not turn an opaque handle into a first name.
    const first = acct.name.trim().split(/\s+/)[0];
    const display = acct.name.includes(' ') && givenName.safeParse(first).success ? first : '';
    await c.query(
      `UPDATE organizer SET account_id=$1,account_name=$2,self_id=$3,active=true,
      interrupted=false,recovery_after=NULL,organizer_name=coalesce(nullif(organizer_name,''),$4)`,
      [acct.id, acct.name, acct.userId, display],
    );
    if (org.account_id) await resetAfterGap(c, true);
    else if (pending.inbox && scope() === 'inbox') await enableInbox(c);
    if (directMessages()) await configureDirectMessages(c);
  });
  return false;
}

// From this instant, eligible current and future chats are discovered when
// they receive a new message. Expanding never scans historical conversations
// or changes existing opt-outs, commitments, or reminders.
export async function enableInbox(c: import('pg').PoolClient) {
  if (scope() !== 'inbox') throw new PublicError('Inbox access is not enabled.', 403);
  const enabled = await c.query(`UPDATE organizer SET all_chats=true,enabled_at=clock_timestamp()
    WHERE active AND account_id IS NOT NULL AND NOT all_chats`);
  if (enabled.rowCount)
    await c.query(`DELETE FROM sync_cursor;
    UPDATE threads SET history=NULL,history_until=NULL,synced=false,sync_after=now(),sync_attempts=0
    WHERE NOT muted`);
}

// Don't send against stale commitments after missing part of a conversation.
export async function resetAfterGap(c: import('pg').PoolClient, reconnect = false) {
  await retainStops(c);
  // Only Unipile missed events. Never erase an uninterrupted signed Meta
  // conversation, reminder or AI claim when group access is reauthorized.
  if (reconnect && scope() === 'bot') {
    const offline = await c.query(
      `UPDATE organizer SET unipile_offline=false WHERE unipile_offline RETURNING meta_dm_key`,
    );
    if (offline.rows[0]?.meta_dm_key) {
      await c.query(`DELETE FROM chat_tasks WHERE chat_id NOT LIKE 'meta:%';
        DELETE FROM bot_direct_probes;
        DELETE FROM bot_actions WHERE chat_id NOT LIKE 'meta:%' AND state IN ('draft','ready','quoted');
        UPDATE events SET body=NULL WHERE chat_id NOT LIKE 'meta:%';
        DELETE FROM chat_routes WHERE NOT verified AND chat_id NOT LIKE 'meta:%';
        UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE status IN ('pending','sending') AND chat_id NOT LIKE 'meta:%';
        UPDATE threads SET plans='[]',history=NULL,synced=false,sync_after=now(),sync_attempts=0,started_at=now() WHERE id NOT LIKE 'meta:%';
        UPDATE sync_cursor SET started_at=now()`);
      return;
    }
  }
  if (scope() === 'bot')
    await c.query(
      "DELETE FROM chat_tasks; DELETE FROM bot_direct_probes; DELETE FROM bot_actions WHERE state IN ('draft','ready','quoted')",
    );
  await c.query(`UPDATE events SET body=NULL;
    DELETE FROM chat_routes WHERE NOT verified;
    UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE status IN ('pending','sending');
    UPDATE threads SET plans='[]',history=NULL,synced=false,sync_after=now(),sync_attempts=0,started_at=now();
    UPDATE sync_cursor SET started_at=now();
    UPDATE organizer SET enabled_at=now() WHERE enabled_at IS NOT NULL`);
}

// Called under the organizer row lock so concurrent approvals and unmuting
// cannot take the same last slot. This never removes an existing approval.
async function requireGroupSlot(c: import('pg').PoolClient) {
  const configured = process.env.HUGO_UNIPILE_GROUP_LIMIT;
  if (configured === undefined || configured === '') return;
  if (!/^\d+$/.test(configured) || !Number.isSafeInteger(Number(configured)))
    throw new PublicError('Check the configured group limit before enabling another group.', 503);
  const { rows } = await c.query<{ active: number }>(
    'SELECT count(*)::int AS active FROM threads WHERE is_group AND bot_approved AND selected AND NOT muted AND NOT stopped',
  );
  if (rows[0].active >= Number(configured))
    throw new PublicError(
      'The active group limit is reached. Mute another group before enabling this one.',
      409,
    );
}

export async function control(raw: unknown, session: string, api?: Unipile) {
  const parsed = action.safeParse(raw);
  if (!parsed.success) throw new PublicError('Check your name, time zone and selection.');
  const data = parsed.data;
  const bot = scope() === 'bot';
  if (bot && ['calendar', 'style', 'activate', 'inbox'].includes(data.action))
    throw new PublicError('Unavailable on a dedicated bot account.', 403);
  return transaction(async (c) => {
    const org = await owner(c, true);
    if (data.action === 'resolve-support') {
      if (!bot || !org.account_id || !(await resolveSupport(c, data.reference)))
        throw new PublicError('Refresh the dashboard and check the current support requests.', 409);
      return { ok: true };
    }
    if (data.action === 'resume-reviewed') {
      if (
        !bot ||
        !org.account_id ||
        !org.enforced ||
        !api ||
        !(await c.query('SELECT 1 FROM bot_enforcement WHERE incident=$1', [data.incident])).rowCount
      )
        throw new PublicError('Refresh and review the current Instagram warning.', 409);
      const account = await withEnforcementReview(() => api.account(org.account_id!));
      if (
        !account.active ||
        account.restriction ||
        account.requiresAuth ||
        account.id !== org.account_id ||
        account.userId !== org.self_id
      )
        throw new PublicError('Resolve the Instagram restriction before resuming.', 409);
      if (!(await c.query('DELETE FROM bot_enforcement WHERE incident=$1', [data.incident])).rowCount)
        throw new PublicError('A new Instagram warning needs review.', 409);
      await resetAfterGap(c);
      return { ok: true };
    }
    if (org.enforced && !['delete', 'mute'].includes(data.action))
      throw new PublicError('Review the Instagram warning before continuing.', 409);
    if (data.action === 'delete') {
      if (org.account_id) {
        if (!api) throw new PublicError('Restore the provider configuration to disconnect the account.', 503);
        try {
          await api.remove(org.account_id);
        } catch (e) {
          if (!(e instanceof ProviderError && e.status === 404)) throw e;
        }
      }
      await clearData(c);
      return { deleted: true };
    }
    if (data.action === 'pause' && data.paused) {
      await retainStops(c);
      if (bot)
        await c.query(
          "DELETE FROM chat_tasks; DELETE FROM bot_direct_probes; DELETE FROM bot_actions WHERE state IN ('draft','ready','quoted')",
        );
      await c.query(
        'UPDATE organizer SET paused=true; UPDATE events SET body=NULL; UPDATE threads SET history=NULL',
      );
      return { ok: true };
    }
    if (data.action === 'style') {
      if (!org.account_id) throw new PublicError('Connect Instagram first.');
      await c.query('UPDATE organizer SET prompt_style=$1', [data.style]);
      return { ok: true };
    }
    if (data.action === 'calendar') {
      if (!org.account_id) throw new PublicError('Connect Instagram first.');
      await c.query('UPDATE organizer SET calendar_key=$1,calendar_read_at=NULL', [
        data.enabled ? token() : null,
      ]);
      return { ok: true };
    }
    if (data.action === 'mute' || data.action === 'unmute') {
      if (!org.account_id) throw new PublicError('Connect Instagram first.');
      const full = org.all_chats && scope() === 'inbox';
      const existing = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [data.chatId]))
        .rows[0];
      if (!full && !existing?.selected) throw new PublicError('Conversation not enabled.');
      if (bot && existing?.bot_approved && !existing.is_group)
        throw new PublicError('Manage private messages in the conversation.', 403);
      if (data.action === 'unmute') {
        if (
          (!full && !(bot && existing?.bot_approved && existing.is_group)) ||
          !existing?.muted ||
          existing.stopped
        )
          throw new PublicError('Participant opt-outs cannot be changed here.', 403);
        if (bot) await requireGroupSlot(c);
        await c.query(
          `UPDATE threads SET muted=false, started_at=clock_timestamp(),synced=true,
          sync_attempts=0,sync_after=NULL WHERE id=$1 AND NOT stopped`,
          [data.chatId],
        );
      } else {
        if (!existing) {
          if (!api || !org.active || !ready()) throw new PublicError('A live connection is required.');
          const chat = await api.chat(org.account_id, data.chatId);
          await addThread(c, chat, false, new Date());
        }
        await mute(c, data.chatId);
      }
      return { ok: true };
    }
    if (data.action === 'cancel-handoff') {
      await c.query('DELETE FROM auth_attempt WHERE session_id=$1 AND handoff', [session]);
      return { ok: true };
    }
    if (!api || !ready()) throw new PublicError('Live Instagram access is not configured.', 503);
    if (data.action === 'connect') {
      if (data.restoreOnly && (bot || !org.account_id))
        throw new PublicError('An existing personal account is required.', 400);
      if (data.handle && (!bot || org.account_id))
        throw new PublicError('Choose the bot username during first setup.');
      const method = bot ? 'hosted' : 'pair';
      if (data.method && data.method !== method)
        throw new PublicError('Refresh this dashboard to use the current sign-in method.', 400);
      if (org.account_id && org.active) throw new PublicError('Already connected.');
      const inbox = !org.account_id && scope() === 'inbox';
      if (!org.account_id && inbox !== !!data.inbox)
        throw new PublicError('Setup changed. Refresh to review conversation access.', 409);
      // A returning user may already have renewed their existing grant.
      // Check only their bound account after an explicit tap.
      // Never enumerate accounts or infer a first connection from a handle.
      if (org.account_id && org.self_id) {
        const current = await api.account(org.account_id);
        if (current.id !== org.account_id || current.userId !== org.self_id)
          throw new PublicError('Account mismatch. Reconnect your original account.', 403);
        if (current.active) {
          await c.query('DELETE FROM auth_attempt');
          await c.query(
            'UPDATE organizer SET active=true, interrupted=false, recovery_after=NULL, account_name=$1',
            [current.name],
          );
          await resetAfterGap(c, true);
          return { restored: true };
        }
      }
      // A browser that cannot run the extension may still verify an existing
      // grant. Leave any outstanding Safari approval untouched when revoked.
      if (data.restoreOnly) return { restored: false };
      const state = token();
      const reconnect = org.account_id ?? undefined;
      const handle = botHandle(reconnect ? org.bot_handle : data.handle);
      // Keep the code out of storage. The signed event and the initiating
      // session are both required to bind the approved account.
      const pairing = bot ? null : await api.pairExtension(state, reconnect);
      const expiresAt = new Date(
        Math.min(Date.now() + 600_000, pairing ? Date.parse(pairing.expiresAt) : Infinity),
      );
      await c.query('DELETE FROM auth_attempt');
      await c.query(
        `INSERT INTO auth_attempt(state,session_id,expires_at,expected_id,handoff,inbox)
        VALUES($1,$2,$3,$4,$5,$6)`,
        [state, session, expiresAt, org.account_id, !bot, inbox],
      );
      if (!org.account_id && bot) await c.query('UPDATE organizer SET bot_handle=$1', [handle]);
      if (!org.account_id)
        await c.query('UPDATE organizer SET organizer_name=$1,timezone=$2', [
          bot ? 'Hugo' : (data.name ?? ''),
          bot ? 'America/Vancouver' : data.timezone,
        ]);
      if (pairing) return { code: pairing.code, expiresAt: expiresAt.toISOString() };
      const url = await api.authLink(origin() + '/api/callback', state, reconnect, {
        method: 'credentials',
        loginHint: handle,
      });
      return { url };
    }
    if (!org.account_id || !org.active) throw new PublicError('Reconnect Instagram to continue.');
    if (data.action === 'pause') {
      if (org.paused) await resetAfterGap(c);
      await c.query('UPDATE organizer SET paused=false');
      return { ok: true };
    }
    if (org.paused) throw new PublicError('Resume to manage plans.');
    if (data.action === 'select') {
      if (org.all_chats || scope() === 'inbox')
        throw new PublicError('Use Conversations to manage individual chats.');
      if (bot) await requireGroupSlot(c);
      const chat = await api.chat(org.account_id, data.chatId);
      if (bot) {
        if (!chat.group || chat.id !== data.chatId) throw new PublicError('Choose an existing group chat.');
        // No personal DM prerequisite and no historical sync. Approval starts now.
        const created = await c.query(
          `INSERT INTO threads(id,name,is_group,selected,bot_approved,started_at,synced,sync_after)
          VALUES ($1,$2,true,true,true,clock_timestamp(),true,NULL) ON CONFLICT DO NOTHING`,
          [chat.id, chat.name],
        );
        if (!created.rowCount) throw new PublicError('This group has already been reviewed.');
        // Only first-time approval queues a welcome. Never scan existing
        // threads or re-queue after reconnecting, resuming or unmuting.
        await c.query(
          `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
           VALUES($1,'welcome',1,'welcome',clock_timestamp())`,
          [chat.id],
        );
        await c.query('UPDATE organizer SET enabled_at=coalesce(enabled_at,now())');
        return { ok: true };
      }
      if (chat.group && scope() === 'pilot')
        throw new PublicError('Group chats are not enabled in this pilot.');
      const selected = await c.query('SELECT 1 FROM threads WHERE selected AND is_group=$1', [chat.group]);
      if (selected.rowCount) throw new PublicError('This selection is already set.');
      if (chat.group && !(await c.query('SELECT 1 FROM threads WHERE selected AND NOT is_group')).rowCount)
        throw new PublicError('Start with one friend.');
      await addThread(c, chat, true, new Date());
      if (!org.enabled_at && data.name) await c.query('UPDATE organizer SET organizer_name=$1', [data.name]);
      await c.query('UPDATE organizer SET enabled_at=coalesce(enabled_at,now())');
      return { ok: true };
    }
    if (data.action === 'inbox') {
      if (scope() !== 'inbox') throw new PublicError('Inbox access is not enabled.');
      await enableInbox(c);
      return { ok: true };
    }
    const t = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [data.chatId])).rows[0];
    const p = t?.plans.find((p) => p.id === data.planId);
    if (!p || !allowed(org, t) || p.status !== 'suggested' || Date.parse(p.startsAt) <= Date.now())
      throw new PublicError('This suggestion is no longer available.');
    p.status = data.action === 'dismiss' ? 'cancelled' : 'confirming';
    p.reminderAt = reminderTime(p.startsAt, p.timeZone, new Date().toISOString());
    await save(c, t, t.plans);
    return { ok: true };
  });
}

async function listPlans() {
  const results = await db().query<Thread>(
    "SELECT * FROM threads WHERE (selected OR (NOT muted AND plans<>'[]')) AND (NOT bot_approved OR is_group) ORDER BY started_at",
  );
  const failed = (await db().query<Delivery>("SELECT * FROM deliveries WHERE status='unavailable'")).rows;
  return { threads: results.rows, failed };
}

// Only expose a fixed status vocabulary. No provider error strings, tokens,
// recipient IDs or configuration fingerprints belong in the dashboard.
const metaIssue = z.enum([
  'auth',
  'configuration',
  'identity',
  'webhook',
  'subscriptions',
  'existing_chats',
  'restriction',
  'rate_limit',
  'unavailable',
]);
async function operatorMeta(o: Owner): Promise<MetaStatus> {
  const { route, mode, configured, verifiedAt, checkedAt, issue } = await metaStatus(o);
  return {
    route,
    mode,
    configured,
    verifiedAt,
    checkedAt,
    issue: issue ? (metaIssue.safeParse(issue).data ?? 'unavailable') : undefined,
  };
}
async function operatorMetrics(accountId: string, o: Owner) {
  const [activity, enforcement, endpoints, meta, reports, support] = await Promise.all([
    botActivity(accountId),
    enforcementStatus(),
    providerUsage(),
    operatorMeta(o),
    taskReports(),
    pendingSupport(),
  ]);
  const { alerts, callsToday, searchesToday, usdToday, unknownPriceCalls, deliveries, replyP95Ms } = activity;
  // A failed metrics query must never clear an active approval hold.
  const history = deliveries
    ? { historyRetryAt: activity.historyRetryAt, historyUsage: activity.history }
    : {
        historyRetryAt: (await historyRetryAt(accountId))?.toISOString(),
        historyUsage: await historyUsage(accountId),
      };
  return {
    ...history,
    enforcement,
    meta,
    endpoints,
    monitor: {
      support,
      reports,
      deliveries,
      replyP95Ms,
      unavailable: alerts.includes('metrics_unavailable'),
      lowHistory: alerts.includes('history_low'),
      highSpend: alerts.includes('spend_high'),
      incompleteSpend: alerts.includes('spend_incomplete'),
      highFailureRate: alerts.includes('delivery_failures'),
      slowReplies: alerts.includes('slow_replies'),
    },
    usage:
      process.env.IGBOT_RECORD_USAGE === '1' &&
      callsToday !== undefined &&
      searchesToday !== undefined &&
      usdToday !== null &&
      unknownPriceCalls !== null
        ? {
            model: botModel(),
            calls: callsToday,
            searches: searchesToday,
            usd: usdToday,
            unpriced: unknownPriceCalls,
          }
        : undefined,
  };
}

export async function status(session: string | null, api?: Unipile) {
  const result: SetupState = {
    botHandle: botHandle(),
    ...(scope() === 'bot' && { directMessages: directMessages() }),
    ready: ready(),
    signedIn: !!session,
    ai: !!process.env.OPENAI_API_KEY,
    inboxDefault: scope() === 'inbox',
  };
  if (!session) return result;
  if (ready() && api) result.linking = await finishLink(session, api);
  const o = await owner();
  if (result.botHandle) result.botHandle = botHandle(o.bot_handle);
  if (scope() !== 'bot' && !o.active && result.ready) {
    // Resume waiting after a mobile tab reload without persisting or
    // reissuing a private extension code, state, or authorization URL.
    const wait = await db().query<{ expires_at: Date }>(
      'SELECT expires_at FROM auth_attempt WHERE session_id=$1 AND handoff AND expires_at>now()',
      [session],
    );
    result.pendingApprovalUntil = wait.rows[0]?.expires_at.toISOString();
  }
  if (!o.account_id) return result;
  const { threads: allThreads, failed } = await listPlans();
  const threads = allThreads.filter((t) => !!t.bot_approved === (scope() === 'bot'));
  const full = o.all_chats && scope() === 'inbox';
  const plans: PlanCard[] = [];
  for (const t of threads)
    for (const p of t.plans) {
      const failure = failed.find((d) => d.chat_id === t.id && d.plan_id === p.id && current(p, d));
      if ((!failure && ['cancelled', 'declined'].includes(p.status)) || Date.parse(p.startsAt) <= Date.now())
        continue;
      plans.push({
        id: p.id,
        title: p.title,
        location: p.location,
        needs: p.needs,
        startsAt: p.startsAt,
        timeZone: p.timeZone,
        reminderAt: p.reminderAt,
        secondReminderAt: p.secondReminderAt,
        openInvite: p.openInvite,
        chatId: t.id,
        chat: t.name,
        count: p.yes.length,
        total: p.participants.length,
        status: p.status,
        failure: failure?.kind ?? null,
        copyText: failure ? deliveryText(p, failure.kind, o) : null,
      });
    }
  result.profile = {
    ...(scope() === 'bot' && {
      actions: await actionCards(),
      ...(await operatorMetrics(o.account_id, o)),
      missedReplies: (
        await db().query<{ count: number }>(
          `SELECT count(*)::int AS count FROM deliveries d JOIN threads t ON t.id=d.chat_id
         WHERE t.bot_approved AND t.is_group AND t.selected AND d.kind='reply'
         AND d.status='unavailable' AND d.attempted_at > now()-interval '24 hours'
         AND d.attempted_at >= t.started_at`,
        )
      ).rows[0].count,
      tools: {
        ...(process.env.HUGO_WEB_ENABLED === '1' && {
          web: !!process.env.OPENAI_API_KEY,
          desktop: process.env.HUGO_ISOLATED_DESKTOP === '1',
        }),
        catalog: catalogNames(),
        email: toolAvailable('email'),
        calendar: toolAvailable('calendar'),
        task: toolAvailable('task'),
        table: !!createActionProvider('restaurant') && !createActionProvider('restaurant')?.channel,
        ...(createActionProvider('restaurant', undefined, 'venue-email') && { venueEmail: true }),
        ...(createActionProvider('restaurant', undefined, 'phone') && { venuePhone: true }),
      },
    }),
    account: o.account_name || 'Instagram',
    name: o.organizer_name,
    promptStyle: o.prompt_style,
    timezone: o.timezone,
    active: o.active,
    interrupted: o.interrupted,
    paused: o.paused,
    google: scope() === 'bot' ? undefined : await googleStatus(),
    worker: workerFresh(o.worker_at ? (Date.now() - o.worker_at.getTime()) / 1000 : null),
    calendar: o.calendar_key ? origin() + '/api/calendar/' + mac('calendar', o.calendar_key) + '.ics' : null,
    googleFeed: o.calendar_key
      ? origin() + '/api/calendar/' + mac('google-feed', o.calendar_key) + '.ics'
      : null,
    all: full,
    excludedCount: full
      ? (await db().query('SELECT count(*)::int AS total FROM threads WHERE muted')).rows[0].total
      : undefined,
    allowGroups: scope() === 'groups' || scope() === 'inbox' || scope() === 'bot',
    allowAll: scope() === 'inbox',
    chats: threads
      .filter((t) => !full && t.selected)
      .map((t) => ({
        id: t.id,
        name: t.name,
        group: t.is_group,
        muted: t.muted,
        ...(t.bot_approved && { stopped: t.stopped }),
        syncFailed: t.sync_attempts >= 3,
      })),
    plans: plans.sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
  };
  return result;
}

export async function calendarFeed(key: string) {
  const o = await owner();
  const google = !!o.calendar_key && key === mac('google-feed', o.calendar_key) + '.ics';
  if (!o.calendar_key || (!google && key !== mac('calendar', o.calendar_key) + '.ics'))
    throw new PublicError('No calendar found.', 404);
  const { threads, failed } = await listPlans();
  const entries: CalendarEntry[] = [];
  for (const t of threads.filter((t) => !t.bot_approved))
    for (const p of t.plans) {
      const cancelled = !onCalendar(p);
      const startsAt = cancelled ? p.withdrawnStart : p.startsAt;
      if (!startsAt) continue;
      const unavailable =
        !o.active ||
        o.paused ||
        failed.some(
          (d) => d.kind === 'remind' && d.chat_id === t.id && d.plan_id === p.id && d.revision === p.revision,
        );
      const status = cancelled
        ? 'cancelled'
        : p.status === 'reconfirmed'
          ? 'reconfirmed'
          : unavailable
            ? 'unavailable'
            : 'confirmed';
      entries.push({
        id: t.id + '|' + p.id,
        title: p.title,
        startsAt,
        reminderAt: cancelled ? null : p.reminderAt,
        revision: p.revision * 10 + ['confirmed', 'unavailable', 'reconfirmed', 'cancelled'].indexOf(status),
        status,
        checkInText: cancelled ? '' : reminderText({ ...p, location: undefined }, o.organizer_name),
      });
    }
  const feed = createCalendar(entries, new Date(), google ? 'google' : 'private');
  await db().query('UPDATE organizer SET calendar_read_at=now() WHERE calendar_key=$1', [o.calendar_key]);
  return feed;
}
