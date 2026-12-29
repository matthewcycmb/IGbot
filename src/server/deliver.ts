import { currentPickup } from './hosted-pickup';
import { queueConfirmation, deliverConfirmation } from './booking-receipts';
import type { ConfirmationImage } from './confirmation-image';
import { allowedTestChat } from './practice-order';
import type { FollowUpTarget } from './late-reply';
import { isTaskReason, recordTaskReport, reportTaskFailure } from './task-reports';
import { appointmentPlan, withAppointment } from './appointment-plan';
import { appointmentVote } from '../planner/time';
import { checkedFormReply, checkedMetaFormQuestion, clearMetaFormAttempt } from './form-flow';
import type { FormTransport } from './waitlist';
import type { PoolClient } from 'pg';
import { withReminderCapacity } from './provider-usage';
import { enforcementActive, enforcePause } from './enforcement';
import { CapacityHeld, ProviderError, type RemoteMessage } from '../provider';
import { pendingFor } from './reconcile';
import { groupWelcome } from '../group-welcome';
import { chatVoice } from './chat-voice';
import {
  confirmationText,
  followUpText,
  isConfirmReaction,
  receiptText,
  reminderText,
  type Message,
  type Plan,
} from '../planner';
import { allowed, db, workerOwner, transaction, type Delivery, type Owner, type Thread } from './db';
import { botHandle, mac, open, scope, seal } from './config';
import { metaRecipient, withoutPhonePreviews } from './meta-routing';
import { isMetaChat, channelOwner } from './meta-config';
import { graph, recordGraphFailure, MetaAdmissionHold } from './meta-transport';
import { fitsMetaText, hasPrivateActionLink, MetaError } from './meta-client';
import { historyRetryAt } from './instagram';
import type { BotAI } from './bot-ai';
import { nudgeContext, stillOpen, suggestNudge } from './group-nudges';
import type { BotReply } from './group-bot';
import type { ChatReminder } from './chat-reminders';
import { acknowledgeReminderMail, deliverReminderMail } from './reminder-email';
import { executePin } from './bot-pins';
import { activeStart } from './inbox';
import {
  deliveryKinds,
  bindReactionAliases,
  history,
  reactionActor,
  reconcile,
  save,
  withdrawReaction,
  type Client,
} from './process';

export function current(p: Plan | undefined, d: Delivery): p is Plan {
  return (
    !!p &&
    p.revision === d.revision &&
    Date.parse(p.startsAt) > Date.now() &&
    deliveryKinds(p).includes(d.kind)
  );
}
export function deliveryText(p: Plan, kind: Delivery['kind'], o: Owner) {
  if (kind === 'confirm') return confirmationText(p, o.organizer_name, o.prompt_style);
  if (kind === 'followup') return followUpText(p, o.organizer_name);
  if (kind === 'remind' || kind === 'second') return reminderText(p, o.organizer_name, kind === 'second');
  return receiptText(p, o.organizer_name);
}
const keys = (d: Delivery) => [d.chat_id, d.plan_id, d.revision, d.kind];
const scheduledDelivery = (d: Delivery) => ['chat_reminder', 'remind', 'second'].includes(d.kind);
const reportUndelivered = (d: Delivery, t: Thread) =>
  recordTaskReport(scheduledDelivery(d) ? 'reminder_delivery' : 'delivery', t, JSON.stringify(keys(d)));
const whereKey = 'chat_id=$1 AND plan_id=$2 AND revision=$3 AND kind=$4';
const replyLifetime = 90_000;

// Only an ordinary reply to the latest text is safe to hold briefly. Never
// delay a write, an action notice, or a follow-up tied to an earlier turn.
async function currentSource(
  c: PoolClient,
  row: Thread,
  d: Delivery,
  reply: BotReply | undefined,
  at: number,
) {
  if (
    scope() !== 'bot' ||
    !row.bot_approved ||
    d.kind !== 'reply' ||
    d.revision !== 1 ||
    d.plan_id.startsWith('action:') ||
    reply?.quoteId !== d.plan_id ||
    reply.pin ||
    reply.form ||
    d.digest ||
    d.provider_id ||
    !(at < +d.due_at + replyLifetime)
  )
    return;
  const source = history(row).at(-1);
  if (!source || source.id !== d.plan_id || source.senderId === 'owner' || source.voiceKey) return;
  if (!row.is_group && source.senderId !== row.direct_peer) return;
  const time = Date.parse(source.at);
  if (!(time >= +row.started_at && time <= Date.now() + 5000 && at < time + replyLifetime)) return;
  const mark = await c.query(
    `SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=$2 AND digest=$3
     AND NOT EXISTS (SELECT 1 FROM bot_actions WHERE chat_id=$1 AND $2=ANY(sources))
     AND NOT EXISTS (SELECT 1 FROM chat_tasks WHERE chat_id=$1 AND source_id=$2)`,
    [row.id, source.id, mac('content', source.text)],
  );
  if (mark.rowCount) return source;
}

function unchanged(row: Thread, source: Message, recent: RemoteMessage[], requireLatest = true) {
  const matches = recent.filter((m) => m.chatId === row.id && m.id === source.id);
  const [m] = matches;
  return (
    matches.length === 1 &&
    !m.self &&
    !m.voice &&
    m.at === source.at &&
    m.text === source.text &&
    m.replyTo === source.replyTo &&
    mac('participant', JSON.stringify([row.id, m.senderId])) === source.senderId &&
    (!requireLatest ||
      !recent.some(
        (other) =>
          other.chatId === row.id && other.id !== source.id && Date.parse(other.at) >= Date.parse(source.at),
      ))
  );
}

// Commit the reservation *before* talking to the provider. A crash or a lost
// response must never cause the same invitation to be posted twice.
async function claim() {
  return transaction(async (c) => {
    const o = await workerOwner(c);
    if (o.enforced) return null;
    const bot = scope() === 'bot';
    // Priority across conversations only. One committed send at a time per
    // thread, including during the gap between reservation and preflight.
    const d = (
      await c.query<Delivery>(`SELECT d.* FROM deliveries d ${bot ? 'JOIN threads t ON t.id=d.chat_id' : ''}
      WHERE d.status='pending' AND d.due_at<=now()
      ${
        bot
          ? `AND (d.defer_until IS NULL OR d.defer_until<=now())
        AND NOT EXISTS (SELECT 1 FROM deliveries prior WHERE prior.chat_id=d.chat_id
          AND (prior.status='sending' OR (d.kind<>'welcome' AND prior.status='pending'
          AND (prior.defer_until IS NULL OR prior.defer_until<=now())
          AND (prior.due_at,coalesce(prior.queue_order,0),prior.plan_id,prior.revision,prior.kind)<(d.due_at,coalesce(d.queue_order,0),d.plan_id,d.revision,d.kind))))`
          : ''
      }
      AND NOT EXISTS (${pendingFor('d.chat_id')})
      AND (d.kind='welcome' OR NOT EXISTS (
        SELECT 1 FROM deliveries w WHERE w.chat_id=d.chat_id AND w.plan_id='welcome'
          AND w.revision=1 AND w.kind='welcome' AND w.status IN ('pending','sending')
      ))
      ORDER BY ${bot ? "CASE WHEN d.kind IN ('chat_reminder','remind','second') THEN 0 ELSE 1 END," : ''} d.due_at,${bot ? 'coalesce(d.queue_order,0),' : ''}d.chat_id,d.plan_id,d.revision,d.kind
      LIMIT 1 FOR UPDATE ${bot ? 'OF t,d' : ''} SKIP LOCKED`)
    ).rows[0];
    if (!d) return null;
    if (
      bot &&
      (await c.query("SELECT 1 FROM deliveries WHERE chat_id=$1 AND status='sending'", [d.chat_id])).rowCount
    )
      return null;
    const t = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [d.chat_id])).rows[0];
    const p = t.plans.find((p) => p.id === d.plan_id);
    const maxAge =
      d.defer_until && d.kind === 'reply' ? replyLifetime : d.kind === 'remind' && !p?.bot ? 3600000 : 300000;
    const overdue = Date.now() - d.due_at.getTime() > maxAge;
    const cue =
      d.kind === 'nudge' && t.bot_approved && t.is_group
        ? nudgeContext(history(t), d.plan_id, botHandle(o.bot_handle), o.timezone)
        : undefined;
    const valid =
      d.kind === 'welcome'
        ? t.bot_approved && t.is_group && d.plan_id === 'welcome' && d.revision === 1
        : d.kind === 'nudge'
          ? cue
          : d.kind === 'reply' || d.kind === 'chat_reminder'
            ? t.bot_approved && d.reply_body
            : current(p, d);
    const status: Delivery['status'] = !valid
      ? 'cancelled'
      : !allowed(channelOwner(o, t.id), t) || overdue
        ? 'unavailable'
        : 'sending';
    await c.query(
      `UPDATE deliveries SET status=$5,attempted_at=now(),reply_body=CASE WHEN $5='sending' THEN reply_body END WHERE ${whereKey}`,
      [...keys(d), status],
    );
    if (status === 'unavailable' && overdue && t.bot_approved && allowed(channelOwner(o, t.id), t))
      await reportUndelivered(d, t);
    return { ...d, status, cue };
  });
}

async function rememberSend(
  c: PoolClient,
  row: Thread,
  receiptId: string,
  sentAt: string,
  text: string,
  reply?: BotReply,
  correction = false,
) {
  const recent = history(row)
    .filter((m) => Date.parse(m.at) > Date.now() - 86400000)
    .slice(-19);
  const prompt = text.replace(
    /\n?https?:\/\/[^\s/]+\/(?:(?:reminder|assist|checkout|connect|cart)#[\w-]+|waitlist(?:\/live)?#[\w-]{43})/gi,
    '',
  );
  recent.push({
    senderId: 'owner',
    id: receiptId,
    at: sentAt,
    // Drop the whole message if an encoded or wrapped invitation remains.
    text: hasPrivateActionLink(prompt) ? '' : prompt,
    replyTo: reply?.quoteId,
    ...(reply?.browserPage && !row.is_group && { browserPage: reply.browserPage }),
    ...(reply?.reminderTimePrompt && { reminderTimePrompt: true as const }),
    ...(reply?.reminderOffer && { reminderOffer: reply.reminderOffer }),
    ...(reply?.form && (!reply.form.submit || correction) && { privateForm: true as const }),
  });
  await c.query("UPDATE threads SET history=$1,history_until=now()+interval '24 hours' WHERE id=$2", [
    seal(row.id, recent),
    row.id,
  ]);
}

export async function deliverNext(
  api: Client,
  injected?: BotAI,
  transport?: FormTransport,
  onQuestion?: (target: FollowUpTarget) => void,
  signals?: { waitingForReceipt: () => void; waitedForCapacity: () => void },
) {
  let confirmationId: string | undefined;
  let question: FollowUpTarget | undefined;
  const d = await claim();
  if (!d) return false;
  if (d.status !== 'sending') return true;
  const scheduled = scope() === 'bot' && scheduledDelivery(d);
  const timings: Record<string, number> = {};
  let sourceTime: Date | undefined;
  let refillMs: number | undefined;
  let historyDelay: number | undefined;
  let complete: (() => Promise<void>) | undefined;
  let prepareBooking: (() => Promise<void>) | undefined;
  const hint = d.cue ? await suggestNudge(d.cue, injected) : undefined;
  const send = () =>
    transaction(async (c) => {
      const o = channelOwner(await workerOwner(c), d.chat_id);
      const row = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [d.chat_id]))
        .rows[0];
      const p = row?.plans.find((p) => p.id === d.plan_id);
      const finish = async (status: string, providerId?: string, digest?: string, writer = c) => {
        const result = await writer.query(
          `UPDATE deliveries SET status=$5,provider_id=$6,digest=$7,reply_body=CASE WHEN $5='pending' THEN reply_body END WHERE ${whereKey} AND status='sending'`,
          [...keys(d), status, providerId, digest],
        );
        if (status === 'unavailable' && result.rowCount && row?.bot_approved) await reportUndelivered(d, row);
      };
      if (!row || !allowed(o, row) || !o.account_id) return finish('cancelled');
      const meta = isMetaChat(row.id);
      // A stop, deletion or edit can cancel a claimed answer before it is sent.
      const reservation = (
        await c.query<Delivery>(
          `SELECT * FROM deliveries WHERE ${whereKey} AND status='sending' FOR UPDATE`,
          keys(d),
        )
      ).rows[0];
      if (!reservation) return;
      const welcome = d.kind === 'welcome';
      const handle = botHandle(o.bot_handle);
      if (welcome && (!row.is_group || !row.bot_approved || !handle || o.interrupted))
        return finish('cancelled');
      if (d.cue && (!hint || !row.is_group || !row.bot_approved)) return finish('cancelled');
      row.started_at = activeStart(o, row);
      const reminder =
        d.kind === 'chat_reminder' && reservation.reply_body
          ? open<ChatReminder>(row.id, reservation.reply_body)
          : undefined;
      if (d.kind === 'chat_reminder') {
        if (
          !reminder ||
          (reminder.calendarOnly && !reminder.email) ||
          !row.bot_approved ||
          o.interrupted ||
          scope() !== 'bot' ||
          reminder.quoteId !== d.plan_id ||
          !(Date.parse(reminder.sourceAt) >= +row.started_at) ||
          (!row.is_group && reminder.requester !== row.direct_peer)
        )
          return finish('cancelled');
        if (reminder.email) return finish(await deliverReminderMail(c, o, row, reservation, reminder));
        // Edits to either half of a two-message request revoke the request,
        // even when the chat's short conversation history has expired.
        if (
          reminder.originalId &&
          (
            await c.query(
              'SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=$2 AND digest IS NULL',
              [row.id, reminder.originalId],
            )
          ).rowCount
        )
          return finish('cancelled');
      }
      const reply: BotReply | undefined =
        reminder ??
        (d.cue && hint
          ? { text: hint, quoteId: d.plan_id }
          : d.kind === 'reply' && row.bot_approved && reservation.reply_body
            ? open<BotReply>(row.id, reservation.reply_body)
            : undefined);
      if (row.support_paused && d.kind === 'reply' && !reply?.support) return finish('cancelled');
      let correction = false;
      if (reply?.reminderDueAt && Date.parse(reply.reminderDueAt) <= Date.now()) return finish('cancelled');
      if (
        reply?.payUrl &&
        (!meta || row.is_group || !(await currentPickup(c, row.id, d.plan_id, reply.payUrl)))
      )
        return finish('cancelled');
      const isReceipt = d.kind === 'locked' || d.kind === 'rechecked';
      let text = reply?.text ?? (current(p, d) ? deliveryText(p, d.kind, o) : '');
      // Use the exact final wording in the outbound digest, echo detection
      // and conversation memory, including replies that come from rules.
      if (welcome && handle) text = groupWelcome();
      else if (row.bot_approved && !reply?.setupToken) {
        const update = !reply || d.plan_id.startsWith('action:');
        text = chatVoice(text, update ? 'update' : 'chat');
      }
      if (!text.trim()) return finish('cancelled');
      let digest = mac('outbound', text);
      let booking: Plan | undefined;
      let receipt: { id: string };
      let sentAt: string;
      const defer = async (until: Date) => {
        // The claim commits before provider work. Release it exactly once and
        // only after a read cooldown or a local pre-dispatch quota hold.
        if (d.defer_until || o.interrupted) return finish('unavailable');
        const retry = new Date(+until + 100);
        if (scheduled) {
          if (+retry >= +d.due_at + 300000) return finish('unavailable');
        } else {
          if (!(await currentSource(c, row, d, reply, +retry))) return finish('unavailable');
          if ((await c.query(pendingFor('$1') + ' LIMIT 1', [d.chat_id])).rowCount)
            return finish('cancelled');
        }
        await c.query(
          `UPDATE deliveries SET status='pending',defer_until=$5,attempted_at=NULL
         WHERE ${whereKey} AND status='sending' AND defer_until IS NULL`,
          [...keys(d), retry],
        );
      };
      let actionStarted = false;
      try {
        const source = d.defer_until && !scheduled && (await currentSource(c, row, d, reply, Date.now()));
        if (d.defer_until && !scheduled && (o.interrupted || !source)) return finish('cancelled');
        const retryAt = meta ? undefined : await historyRetryAt(o.account_id);
        if (retryAt) return defer(retryAt);
        const checksStarted = Date.now();
        // These reads overlap. Measure each completion from the same start
        // and record them inside the existing anonymous reply batch.
        const checked =
          (stage: string) =>
          <T>(result: T) => {
            timings[stage] = Math.max(0, Date.now() - checksStarted);
            return result;
          };
        const recipient = meta ? await metaRecipient(c, o, row) : undefined;
        // Keep the chat locked through the actual dispatch (including the
        // shared quota check). Only a plain Meta reply can finish separately.
        const outgoing =
          recipient &&
          d.kind === 'reply' &&
          reply &&
          !reply.form &&
          !reply.receiptPreview &&
          !reply.setupToken &&
          !reply.payUrl &&
          !reply.pin &&
          !reply.reminderDueAt &&
          !d.defer_until
            ? Promise.withResolvers<void>()
            : undefined;
        const client = recipient ? graph(o, scheduled, outgoing?.resolve) : undefined;
        let recent: RemoteMessage[] = [];
        let unverifiableForm = false;
        if (recipient && client) {
          if (reply?.pin || d.cue || d.plan_id.startsWith('action:')) return finish('cancelled');
          // A signed webhook identifies both participants. Re-read mutable
          // source evidence before a form action, appointment or delayed reply.
          if (reply?.form?.submit || source || (p?.appointment && d.kind === 'confirm')) {
            try {
              const submission = reply?.form?.submit
                ? {
                    bookingApproval: d.plan_id,
                    formId: reply.form.approvalTurns ? reply.form.id : undefined,
                    turns: reply.form.approvalTurns,
                  }
                : undefined;
              const page = await client.history(recipient.id, submission).then(checked('verify_history'));
              const messages = await withoutPhonePreviews(c, row.id, client.accountId, recipient.id, page);
              recent = messages.map((m) => ({
                ...m,
                chatId: row.id,
                senderId: m.self ? o.self_id! : recipient.id,
              }));
            } catch (error) {
              // A quick correction may land in the same two-read window as
              // the first request. Only a local hold before the form action
              // can wait. Never repeat a provider write or ignore Retry-After.
              if (
                reply?.form?.snappy &&
                reply.form.submit &&
                !historyDelay &&
                error instanceof MetaAdmissionHold &&
                error.refillMs
              ) {
                historyDelay = error.refillMs;
                return;
              }
              // This is before any external submission. Never turn an ambiguous
              // submission or send failure into a claim that nothing happened.
              if (
                !reply?.form?.submit ||
                !(error instanceof MetaError) ||
                (error.kind !== 'unavailable' && !(error instanceof MetaAdmissionHold))
              )
                throw error;
              unverifiableForm = true;
            }
            if (!unverifiableForm) await reconcile(c, o.account_id, row, recent);
          }
        } else {
          const [acct, chat, messages] = await Promise.all([
            api.account(o.account_id).then(checked('verify_account')),
            api.chat(o.account_id, d.chat_id).then(checked('verify_chat')),
            api
              .messages(
                o.account_id,
                d.chat_id,
                o.all_chats || row.bot_approved ? new Date(row.started_at.getTime() - 1) : undefined,
              )
              .then(checked('verify_history'))
              .catch((err: unknown) => {
                if (err instanceof CapacityHeld) throw err;
                if (
                  scope() === 'bot' &&
                  err instanceof ProviderError &&
                  err.status === 429 &&
                  err.retryAfter &&
                  err.retryAfter > 0
                )
                  return new Date(Date.now() + err.retryAfter * 1000);
                throw err;
              }),
          ]);
          if (acct.restriction && scope() === 'bot') {
            if (!(await enforcementActive())) await enforcePause(o.account_id, 'account_locked');
            return finish('unavailable');
          }
          if (
            !acct.active ||
            acct.id !== o.account_id ||
            acct.userId !== o.self_id ||
            chat.id !== d.chat_id ||
            row.is_group !== chat.group
          )
            return finish('unavailable');
          if (messages instanceof Date) return defer(messages);
          recent = messages;
          await reconcile(c, o.account_id, row, recent);
        }
        if (source && !unchanged(row, source, recent)) return finish('cancelled');
        // Status checks can finish well after approval. Suppress a receipt
        // when any source in this group has since changed or disappeared.
        if (reply && /^action:[0-9a-f-]{36}$/.test(d.plan_id)) {
          if (o.interrupted || !row.bot_approved || !row.is_group) return finish('cancelled');
          const sources = await c.query<{ source: string; digest: string | null }>(
            `SELECT source,m.digest FROM bot_actions a
           CROSS JOIN LATERAL unnest(a.sources) AS s(source)
           LEFT JOIN message_marks m ON m.chat_id=a.chat_id AND m.message_id=source
           WHERE a.chat_id=$1 AND a.id=$2 AND a.created_at >= $3`,
            [row.id, d.plan_id.slice(7), row.started_at],
          );
          if (
            !sources.rowCount ||
            !sources.rows.every(({ source, digest }) =>
              recent.some(
                (m) => !m.self && m.id === source && m.chatId === row.id && mac('content', m.text) === digest,
              ),
            )
          )
            return finish('cancelled');
        }
        if (d.cue && !stillOpen(d.cue, row.id, recent)) return finish('cancelled');
        if (p?.bot && d.kind === 'confirm') {
          if (p.appointment && !p.appointmentPin) {
            const sources = history(row);
            if (
              !p.evidence.length ||
              !p.evidence.every((id) => {
                const message = sources.find((m) => m.id === id);
                return message && unchanged(row, message, recent, false);
              })
            ) {
              await save(
                c,
                row,
                row.plans.map((plan) =>
                  plan.id === p.id ? { ...plan, status: 'cancelled', reminderAt: null } : plan,
                ),
              );
              return finish('cancelled');
            }
          }
          bindReactionAliases(p, row.id, recent);
        }
        // Instagram does not guarantee a removal notification for a reaction.
        if ((d.kind === 'remind' || d.kind === 'second') && p?.promptId && p.reactionYes?.length) {
          // The Graph history API cannot revalidate reactions. Await
          // explicit reconfirmation rather than sending on a stale heart.
          if (meta) return finish('cancelled');
          const reactions = await api.reactions(o.account_id, row.id, p.promptId);
          const present = new Set(
            reactions.filter((r) => isConfirmReaction(r.value)).map((r) => reactionActor(p, row.id, r)),
          );
          const checked = structuredClone(p);
          for (const actor of p.reactionYes) if (!present.has(actor)) withdrawReaction(checked, actor);
          if (checked.status !== 'confirmed') {
            await save(
              c,
              row,
              row.plans.map((plan) => (plan.id === p.id ? checked : plan)),
            );
            return finish('cancelled');
          }
        }
        // A cancellation may have arrived while checking the live chat.
        const pending = await c.query(pendingFor('$1') + ' LIMIT 1', [d.chat_id]);
        if (pending.rowCount) return finish(d.defer_until && !scheduled ? 'cancelled' : 'pending');
        if (reply?.reminderDueAt && Date.parse(reply.reminderDueAt) <= Date.now()) return finish('cancelled');
        if (source && Date.now() >= Math.min(+d.due_at, Date.parse(source.at)) + replyLifetime)
          return finish('cancelled');
        if (row.bot_approved && (await enforcementActive())) return finish('cancelled');
        let appointment = reply?.appointment;
        let issue = reply?.issue;
        let details: ConfirmationImage | undefined;
        const record = (data: ConfirmationImage) => {
          if (!data.practice) details = data;
        };
        if (reply?.receiptPreview) {
          if (!recipient || !allowedTestChat(row.id) || reply.form || o.interrupted)
            return finish('cancelled');
          details = {
            kind: 'snappy',
            storeId: 5065,
            partySize: 4,
            practice: true,
            confirmedAt: new Date().toISOString(),
          };
        }
        if (reply?.form) {
          if (o.interrupted) return finish('cancelled');
          const result = unverifiableForm
            ? (await clearMetaFormAttempt(c, row, d.plan_id, reply.form)) &&
              'i couldn’t verify this chat, so i didn’t submit anything. send the request again to retry.'
            : meta && !reply.form.submit
              ? await checkedMetaFormQuestion(c, row, d.plan_id, reply.form, reply.text)
              : await checkedFormReply(
                  c,
                  row,
                  d.plan_id,
                  reply.form,
                  recent,
                  transport,
                  recipient ? record : undefined,
                );
          if (!result) return finish('cancelled');
          if (result !== true) {
            if (typeof result !== 'string') {
              appointment = 'appointment' in result ? result.appointment : undefined;
              if ('issue' in result && isTaskReason(result.issue)) issue = result.issue;
              if ('correction' in result) {
                // Keep the original delivery classified as a submission (no
                // replay), but bind the next private answer to this exact
                // question. Reporting must not append text to the notice.
                correction = true;
                await recordTaskReport('checkout', row, JSON.stringify(keys(d)));
              }
            }
            text = chatVoice(typeof result === 'string' ? result : result.text);
            digest = mac('outbound', text);
          }
        }
        if (details && recipient && (reply?.form?.submit || reply?.receiptPreview)) {
          confirmationId = await queueConfirmation(
            c,
            row.id,
            recipient.id,
            reply.form?.id ?? d.plan_id,
            details,
          );
        }
        // Turn a verified group receipt itself into the heart prompt. Keep
        // private bookings in their originating DM and never send a second copy.
        if (appointment && row.is_group && row.bot_approved) {
          booking = appointmentPlan(row.plans, appointment, new Date().toISOString());
          if (booking) {
            bindReactionAliases(booking, row.id, recent);
            text = chatVoice(text + '\n\n' + appointmentVote(booking), 'update');
            digest = mac('outbound', text);
          }
        }
        if (reply?.pin && row.bot_approved) {
          actionStarted = true;
          text = chatVoice(await executePin(api, o.account_id, row, reply.pin, recent));
          digest = mac('outbound', text);
        }
        if (
          d.kind === 'reply' &&
          reply &&
          row.bot_approved &&
          (!reply.form || (reply.form.submit && !correction)) &&
          !reply.setupToken &&
          !reply.payUrl &&
          !reply.pin &&
          !reply.reminderDueAt
        ) {
          const reported = await reportTaskFailure(text, row, JSON.stringify(keys(d)), issue);
          if (reported !== text && (!meta || fitsMetaText(reported))) {
            text = reported;
            digest = mac('outbound', text);
          }
        }
        sentAt = new Date().toISOString();
        const sendStarted = Date.now();
        if (recipient && client && !fitsMetaText(text)) {
          if (reply?.form || reply?.reminderDueAt || !reply || reminder) return finish('unavailable');
          text = 'that’s too long for one DM. want me to sum it up?';
          digest = mac('outbound', text);
        }
        // Live Instagram rejects reply_to with 100/2534002 even for a valid
        // webhook MID. Keep the ID locally for context and deduplication, but
        // send one ordinary DM. Group quotes still use the separate provider.
        const measureSend = () => {
          if (
            scope() === 'bot' &&
            process.env.IGBOT_RECORD_USAGE === '1' &&
            d.kind === 'reply' &&
            reply &&
            reply.quoteId === d.plan_id
          ) {
            const sent = Date.now();
            const sourceAt =
              reply.sourceAt ??
              history(row).find((m) => m.id === reply.quoteId && m.senderId !== 'owner')?.at;
            if (sourceAt) {
              const at = Date.parse(sourceAt);
              if (at <= sent && sent - at < 300000) {
                sourceTime = new Date(at);
                timings.reply = sent - at;
                timings.preparation = Math.max(0, +d.due_at - at);
                timings.queue = Math.max(0, checksStarted - +d.due_at);
                timings.verification = sendStarted - checksStarted;
                timings.send = sent - sendStarted;
              }
            }
          }
        };
        if (outgoing && recipient && client) {
          // Handle a pre-dispatch rejection here, where deferral is still safe.
          // Once HTTP has started, never retry even if the receipt is lost.
          const result = client
            .send(
              recipient.id,
              text,
              undefined,
              recipient.last,
              reply?.setupToken,
              reply?.plainSetupLink,
              reply?.payUrl,
            )
            .then(
              (sent) => ({ sent }),
              (error: unknown) => ({ error }),
            );
          const first = await Promise.race([outgoing.promise, result]);
          if (first && 'error' in first) {
            if (first.error instanceof MetaAdmissionHold && first.error.refillMs) {
              // No HTTP request started. Leave the original due time and age
              // intact and repeat the full preflight on the next claim.
              refillMs = first.error.refillMs;
              await c.query(
                `UPDATE deliveries SET status='pending',attempted_at=NULL WHERE ${whereKey} AND status='sending'`,
                keys(d),
              );
              return;
            }
            throw first.error;
          }
          complete = async () => {
            const outcome = await result;
            if ('error' in outcome) await recordGraphFailure(o, outcome.error);
            else measureSend();
            await transaction(async (writer) => {
              const {
                rows: [fresh],
              } = await writer.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [row.id]);
              // STOP, account removal and cleanup win over a delayed receipt.
              if (
                !fresh ||
                !(
                  await writer.query(
                    `SELECT 1 FROM deliveries WHERE ${whereKey} AND status='sending' AND attempted_at IS NOT NULL AND reply_body=$5 FOR UPDATE`,
                    [...keys(d), reservation.reply_body],
                  )
                ).rowCount
              )
                return;
              if ('error' in outcome) return finish('unavailable', undefined, digest, writer);
              if (
                !fresh.stopped &&
                !fresh.muted &&
                fresh.direct_peer === row.direct_peer &&
                fresh.bot_approved
              )
                await rememberSend(writer, fresh, outcome.sent.id, sentAt, text, reply);
              await finish('sent', outcome.sent.id, digest, writer);
            });
          };
          return;
        }
        receipt =
          recipient && client
            ? await client.send(
                recipient.id,
                text,
                undefined,
                recipient.last,
                reply?.setupToken,
                reply?.plainSetupLink,
                reply?.payUrl,
              )
            : await api.send(o.account_id, d.chat_id, text, reply?.omitQuote ? undefined : reply?.quoteId);
        measureSend();
        if (client && recipient && signals && reply?.form?.approvalTurns && !reply.form.submit) {
          const formId = reply.form.id;
          prepareBooking = () =>
            client.prepareBooking(recipient.id, formId).catch((error) => recordGraphFailure(o, error));
        }
      } catch (error) {
        // A local quota hold occurs before HTTP dispatch. Never retry an
        // ambiguous send, form submission, or pin with side effects.
        if (meta) await recordGraphFailure(o, error);
        if (
          (error instanceof CapacityHeld || error instanceof MetaAdmissionHold) &&
          !actionStarted &&
          !reply?.form?.submit
        )
          return defer(new Date(Date.now() + 1000 * (error.retryAfter ?? 60)));
        await finish('unavailable', undefined, digest);
        return;
      }
      // Only pin the newly returned ID of our own group confirmation. A
      // rejected/unknown pin must never cause a resend or repeat a booking.
      const toPin =
        booking ??
        (d.kind === 'confirm' && p?.bot && p.group && (p.appointment || p.participants.length >= 2)
          ? p
          : undefined);
      const previous = booking ?? p;
      // On a revision or cancellation retire only the pin we previously
      // created. Other members' pins are never displaced to make room.
      if (
        row.bot_approved &&
        row.is_group &&
        api.pinMessage &&
        previous?.bot &&
        previous.pinnedPromptId &&
        (booking || d.kind === 'confirm' || (d.kind === 'followup' && previous.status === 'cancelled'))
      ) {
        try {
          await api.pinMessage(o.account_id, row.id, previous.pinnedPromptId, false);
          delete previous.pinnedPromptId;
          delete previous.appointmentPin;
        } catch {
          // A failed cleanup cannot invalidate the newly delivered message.
        }
      }
      if (toPin && row.bot_approved && row.is_group) {
        toPin.appointmentPin = 'unavailable';
        if (api.pinMessage) {
          try {
            await api.pinMessage(o.account_id, row.id, receipt.id, true);
            toPin.appointmentPin = 'pinned';
            toPin.pinnedPromptId = receipt.id;
          } catch {
            // Instagram may disallow pins in this chat. Hearts still work.
          }
        }
      }
      if (booking) {
        booking.promptId = receipt.id;
        booking.promptAt = sentAt;
        await save(c, row, withAppointment(row.plans, booking));
      }
      if (row.bot_approved && !reply?.support) {
        if (meta && d.kind === 'reply' && reply?.emailReminderId)
          await acknowledgeReminderMail(c, row.id, reply.emailReminderId, d.plan_id);
        await rememberSend(c, row, receipt.id, sentAt, text, reply, correction);
      }
      if (
        !meta &&
        onQuestion &&
        row.bot_approved &&
        reply &&
        !reply.pin &&
        !reply.form?.submit &&
        d.kind === 'reply' &&
        text.includes('?') &&
        !d.plan_id.startsWith('action:')
      ) {
        question = {
          accountId: o.account_id,
          chatId: row.id,
          promptId: receipt.id,
          since: Date.parse(sentAt),
        };
        if (!row.is_group && reply.previewUrl) question.previewUrl = reply.previewUrl;
      }
      if (welcome || !p || reply || (p.bot && !p.appointment && (d.kind === 'remind' || d.kind === 'second')))
        return finish('sent', receipt.id, digest);
      if (d.kind === 'remind') {
        p.status = 'checking';
        p.yes = [];
        delete p.reactionYes;
        delete p.reactionAt;
      }
      if (d.kind === 'followup') {
        p.followUpAt = sentAt;
        p.followUpId = receipt.id;
      } else if (isReceipt) p.receiptId = receipt.id;
      else {
        p.promptAt = sentAt;
        p.promptId = receipt.id;
      }
      await c.query('UPDATE threads SET plans=$1,changed_at=now() WHERE id=$2', [
        JSON.stringify(row.plans),
        row.id,
      ]);
      await finish('sent', receipt.id, digest);
    });
  // A request can outlive a failed preflight COMMIT. The original send
  // claim is already durable. Always settle the receipt and any enforcement
  // response, including on rollback, without ever dispatching again.
  try {
    if (scheduled) await withReminderCapacity(send);
    else await send();
    if (historyDelay) {
      // Keep the durable claim but release the connection and thread lock.
      // A fresh preflight rechecks the account, cancellation and chat.
      await new Promise((resolve) => setTimeout(resolve, historyDelay));
      await send();
    }
    if (complete) signals?.waitingForReceipt();
  } finally {
    if (complete) await complete();
  }
  if (refillMs) {
    // Free the connection and chat while another message or STOP arrives.
    await new Promise((resolve) => setTimeout(resolve, refillMs));
    signals?.waitedForCapacity();
    return false;
  }
  if (question) onQuestion?.(question);
  if (confirmationId) {
    signals?.waitingForReceipt();
    await deliverConfirmation(confirmationId);
  }
  if (prepareBooking) {
    // The prompt has been sent and committed. Release the inbound worker and
    // all DB locks before resolving the short-lived directory hint.
    signals?.waitingForReceipt();
    await prepareBooking().catch(() => {});
  }
  // After commit, split preparation at the earliest receipt and the start of
  // the processing transaction. A delayed duplicate can arrive after recovery.
  // Use IDs only for the lookup. Store anonymous durations in one batch.
  if (sourceTime)
    void db()
      .query(
        `WITH source AS (
           SELECT date_trunc('milliseconds',m.recorded_at) AS started,
                  date_trunc('milliseconds',min(e.received_at)) AS arrived
           FROM message_marks m LEFT JOIN events e
             ON e.chat_id=m.chat_id AND e.occurred_at=$5
             AND e.received_at BETWEEN $5 AND m.recorded_at
           WHERE m.chat_id=$3 AND m.message_id=$4 AND m.recorded_at >= $5
           GROUP BY m.recorded_at
         )
         INSERT INTO bot_latency(stage,duration_ms)
         SELECT * FROM unnest($1::text[], $2::integer[])
         UNION ALL
         SELECT stage,(extract(epoch FROM elapsed)*1000)::int
         FROM source CROSS JOIN LATERAL (VALUES
           ('ingress', arrived-$5::timestamptz),
           ('dispatch', started-arrived),
           ('processing', $6::timestamptz-started)
         ) AS part(stage,elapsed)
         WHERE started <= $6 AND elapsed >= interval '0'`,
        [Object.keys(timings), Object.values(timings), d.chat_id, d.plan_id, sourceTime, d.due_at],
      )
      .catch(() => console.warn('Latency measurement unavailable'));
  return true;
}
