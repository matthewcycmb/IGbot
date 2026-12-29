import { isSetupRequest, setupEnabled, setupTurn } from './personal-setup';
import { randomUUID } from 'node:crypto';
import { channelOwner, isMetaChat } from './meta-config';
import { metaRecipient } from './meta-routing';
import { hasPrivateActionLink, MetaError } from './meta-client';
import { beginMetaTyping } from './meta-typing';
import { recordTaskReport, type TaskReason } from './task-reports';
import { leaseMs, startTurnHeartbeat } from './worker-leases';
import { isDeepStrictEqual } from 'node:util';
import { appointmentPlan, withAppointment } from './appointment-plan';
import { groupAppointment } from './booked-appointment';
import {
  isChatReminderCancellation,
  reminderRequest,
  revokeReminderSource,
  scheduleChatReminder,
} from './chat-reminders';
import { cancelPausedControl, cancelReminderControl, withdrawnPlans } from './reminder-control';
import { requestSupport, supportKind } from './support';
import { cancelDraft, isDraftCancellation } from './bot-actions';
import { formTurn, type FormSearch } from './form-flow';
import type { FormTransport } from './waitlist';
import { branchFollowUp, branchSelection, isBranchQuestion } from './big-way';
import { echo, reconcile } from './reconcile';
export { reconcile } from './reconcile';
import type { PoolClient } from 'pg';
import { botReminders, evaluate, reminderTime, type Message, type Plan } from '../planner';
import { acceptsReaction, allHearts, applyReaction } from '../planner/reactions';
import type { BotAI, BotInput } from './bot-ai';
import {
  addressedText,
  assistGroup,
  draftAssistant,
  followsGreeting,
  handleTool,
  queueReply,
} from './group-bot';
import { advanceNudge } from './group-nudges';
import { voiceMarker } from '../provider/voice';
import { readVoice } from './voice';
import { discoverDirect } from './direct';
import type { Chat, ProviderEvent, RemoteMessage, Unipile } from '../provider';
import { allowed, mute, workerOwner, transaction, type Delivery, type Thread, type Owner } from './db';
import { botHandle, mac, open, scope, seal } from './config';
import { activeStart, addThread, lockRoute, messageProof, route, webhookKey } from './inbox';
import { isStopCommand } from '../planner/evaluate';
import { cartFor, privateDetails } from './action-intent';
import { admitTurn, beginTyping, multipleBookings, suspicious } from './hugo-safety';
import { continuesLocation } from './hugo-links';
import { pinRequest } from './bot-pins';
import { ProviderError } from '../provider';

type Client = Pick<Unipile, 'chat' | 'chats' | 'messages' | 'send' | 'account' | 'reactions'> &
  Partial<Pick<Unipile, 'pinMessage' | 'voiceText' | 'typing'>>;
export type { Client };
function normalize(m: RemoteMessage): Message {
  return {
    id: m.id,
    senderId: m.self ? 'owner' : mac('participant', JSON.stringify([m.chatId, m.senderId])),
    at: m.at,
    text: m.text,
    replyTo: m.replyTo,
    ...(m.voice && { voiceKey: voiceMarker(m.voice.id) }),
  };
}
export function history(t: Thread) {
  return t.history && t.history_until && t.history_until.getTime() > Date.now()
    ? open<Message[]>(t.id, t.history).filter((m) => !hasPrivateActionLink(m.text))
    : [];
}

export function onCalendar(p: Plan) {
  return ['confirmed', 'checking', 'reconfirmed'].includes(p.status);
}

// Apply the same checks when enqueueing, claiming and actually sending a DM.
export function deliveryKinds(p: Plan): Delivery['kind'][] {
  const tasks: Delivery['kind'][] = [];
  if (p.status === 'confirming' && !p.promptId) tasks.push('confirm');
  if (
    !p.followUpId &&
    ((p.followUp === 'choice' && p.status === 'deciding') ||
      (p.followUp === 'details' && p.status === 'rescheduling') ||
      (p.followUp === 'approval' && p.status === 'approving') ||
      (p.followUp === 'cancelled' && p.status === 'cancelled'))
  )
    tasks.push('followup');
  if (p.status === 'confirmed' && p.reminderAt) tasks.push('remind');
  if (p.bot && p.status === 'confirmed' && p.secondReminderAt) tasks.push('second');
  if (p.promptId && allHearts(p)) {
    if (p.status === 'confirmed') tasks.push('locked');
    if (p.status === 'reconfirmed') tasks.push('rechecked');
  }
  return tasks;
}

export async function save(c: PoolClient, t: Thread, plans: Plan[], messages?: Message[], timely = true) {
  for (const p of plans) {
    const before = t.plans.find((old) => old.id === p.id);
    // A cancellation in a subscribed calendar refers to the old confirmed
    // time, never to a proposed replacement that isn't approved yet.
    if (onCalendar(p)) delete p.withdrawnStart;
    else if (before && onCalendar(before)) p.withdrawnStart = before.startsAt;
    else if (before?.withdrawnStart) p.withdrawnStart = before.withdrawnStart;
    if (p.status === 'confirmed' && before?.status !== 'confirmed') {
      const now = new Date().toISOString();
      if (p.bot) {
        const schedule = botReminders(p, now);
        // If hearts are restored after the first reminder, keep the second
        // delivery's identity. Reusing the sent first row would lose it.
        if (before?.secondReminderAt && schedule.reminderAt === before.secondReminderAt) {
          schedule.secondReminderAt = schedule.reminderAt;
          schedule.reminderAt = null;
        }
        Object.assign(p, schedule);
      } else p.reminderAt = reminderTime(p.startsAt, p.timeZone, now);
    }
  }
  const snapshot =
    messages && seal(t.id, messages.filter((m) => Date.parse(m.at) > Date.now() - 86400000).slice(-20));
  await c.query(
    `UPDATE threads SET plans=$1,changed_at=now(),
    history=coalesce($3::bytea,history), history_until=CASE WHEN $3 IS NULL THEN history_until ELSE now()+interval '24 hours' END
    WHERE id=$2`,
    [JSON.stringify(plans), t.id, snapshot],
  );
  for (const p of plans) {
    const prior = t.plans.find((old) => old.id === p.id && old.revision === p.revision);
    // Incoming conversation alone cannot change a previous delivery. Admin
    // edits without a history snapshot still reconcile all schedules.
    if (messages && t.bot_approved && prior && isDeepStrictEqual(p, prior)) continue;
    const tasks = deliveryKinds(p);
    await c.query(
      `UPDATE deliveries SET status='cancelled' WHERE chat_id=$1 AND plan_id=$2 AND status='pending' AND kind NOT IN ('reply','nudge','welcome')
      AND (revision<>$3 OR NOT (kind=ANY($4::text[])))`,
      [t.id, p.id, p.revision, tasks],
    );
    for (const kind of tasks) {
      if (kind === 'locked' || kind === 'rechecked') {
        const expected = kind === 'locked' ? 'confirming' : 'checking';
        if (!timely || prior?.status !== expected) continue;
      }
      await c.query(
        `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
      VALUES($1,$2,$3,$4,coalesce($5,now())) ON CONFLICT (chat_id,plan_id,revision,kind)
      DO UPDATE SET status='pending',due_at=excluded.due_at,attempted_at=NULL
        WHERE deliveries.status='cancelled' AND deliveries.provider_id IS NULL AND deliveries.digest IS NULL`,
        [
          t.id,
          p.id,
          p.revision,
          kind,
          kind === 'remind' ? p.reminderAt : kind === 'second' ? p.secondReminderAt : null,
        ],
      );
    }
  }
}

// In the limited pilot only the selected chats can supply proof. Never
// query a webhook ID outside the selection or inspect an unselected chat.
export async function discoverNext(api: Client) {
  return transaction(async (c) => {
    const org = await workerOwner(c);
    if (!org.account_id || !org.enabled_at || org.paused || !org.active || scope() === 'off') return false;
    if (org.all_chats && scope() === 'inbox') return false;
    const t = (
      await c.query<Thread & { proof: string; attempts: number }>(
        `SELECT t.*, r.proof, r.attempts FROM threads t JOIN chat_routes r ON t.id=r.chat_id
        WHERE t.selected AND (NOT t.is_group OR $1) AND NOT t.muted AND NOT r.verified
        AND r.proof IS NOT NULL AND r.run_at<=now() AND r.created_at>=t.started_at
        ORDER BY r.run_at LIMIT 1 FOR UPDATE OF t,r SKIP LOCKED`,
        [scope() !== 'pilot'],
      )
    ).rows[0];
    if (!t || !allowed(org, t)) return false;
    // A participant can be in both the selected DM and the selected group.
    // A DM sender ID is only a hint, never authority to route a group message.
    const candidates: Thread[] = [t];
    if (scope() === 'bot') {
      const others = await c.query<Thread>(`SELECT * FROM threads WHERE selected AND is_group AND bot_approved
        AND NOT muted AND NOT EXISTS (SELECT 1 FROM chat_routes WHERE chat_id=threads.id)`);
      candidates.push(...others.rows);
    } else if (!t.is_group && scope() !== 'pilot') {
      const group = await c.query<Thread>(
        `SELECT * FROM threads WHERE selected AND is_group AND NOT muted AND
         NOT EXISTS (SELECT 1 FROM chat_routes WHERE chat_id=threads.id) LIMIT 1`,
      );
      if (group.rows[0]) candidates.push(group.rows[0]);
    }
    let wait = 5;
    for (const candidate of candidates) {
      let messages: RemoteMessage[];
      try {
        messages = await api.messages(
          org.account_id,
          candidate.id,
          candidate.bot_approved ? new Date(candidate.started_at.getTime() - 1) : undefined,
        );
      } catch (e) {
        wait = e instanceof ProviderError && e.status === 429 ? (e.retryAfter ?? 3600) : 30;
        break;
      }
      if (
        !messages.some(
          (m) =>
            m.chatId === candidate.id &&
            !m.self &&
            (candidate.is_group || m.senderId === candidate.id) &&
            Date.parse(m.at) >= candidate.started_at.getTime() &&
            messageProof(m) === t.proof,
        )
      )
        continue;
      // Updating the pending DM route to the selected group is atomic.
      await c.query(
        'UPDATE chat_routes SET chat_id=$2,verified=true,proof=NULL,run_at=NULL WHERE chat_id=$1',
        [t.id, candidate.id],
      );
      await reconcile(c, org.account_id, candidate, messages);
      return true;
    }
    // Allow for a notification arriving before the provider's inbox updates.
    // Coalesce repeated notifications and back off on unrelated group traffic.
    const exhausted = t.attempts >= 1;
    await c.query(
      `UPDATE chat_routes SET attempts=attempts+1,proof=CASE WHEN $2 THEN NULL ELSE proof END,
         run_at=now()+$3*interval '1 second' WHERE chat_id=$1`,
      [t.id, exhausted, Math.max(wait, exhausted ? 300 : 0)],
    );
    return true;
  });
}

// A reaction may carry only the profile ID. A message from the same
// approved group can attest both IDs. Persist only chat-scoped hashes.
export function bindReactionAliases(p: Plan, chatId: string, recent: RemoteMessage[]) {
  if (!p.bot) return;
  for (const message of recent) {
    if (message.self || message.chatId !== chatId || !message.profileId) continue;
    const actor = mac('participant', JSON.stringify([chatId, message.senderId]));
    if (!p.participants.includes(actor)) continue;
    const alias = mac('participant', JSON.stringify([chatId, message.profileId]));
    if (alias === actor) continue;
    const prior = p.reactionAliases?.[alias];
    if (p.participants.includes(alias) || (prior && prior !== actor))
      throw Error('Ambiguous reaction identity');
    (p.reactionAliases ??= {})[alias] = actor;
  }
}

export function reactionActor(p: Plan, chatId: string, r: { self: boolean; senderId: string }) {
  if (r.self) return 'owner';
  // The only other actor in a verified direct thread is the invited peer.
  // Some reaction payloads include their profile ID instead of their messaging ID.
  if (!p.group && p.participants.length === 2) return p.participants.find((id) => id !== 'owner');
  const actor = mac('participant', JSON.stringify([chatId, r.senderId]));
  return p.bot ? (p.reactionAliases?.[actor] ?? actor) : actor;
}

export { withdrawReaction } from '../planner/reactions';

// Edited evidence and stale change requests can withdraw a commitment,
// but never authorize a new message, including a cancellation receipt.
function retire(p: Plan) {
  p.revision++;
  p.status = 'cancelled';
  p.reminderAt = null;
  if (p.bot) p.secondReminderAt = null;
  p.yes = [];
  delete p.needs;
  delete p.proposalId;
  delete p.proposedAt;
  delete p.followUp;
  delete p.followUpId;
  delete p.followUpAt;
  delete p.promptId;
  delete p.promptAt;
  delete p.receiptId;
  delete p.reactionYes;
  delete p.reactionAt;
}

type DeferredTurn = {
  formSearch?: FormSearch;
  input: BotInput;
  mealFollowup: boolean;
  latest: Message;
  recent: Message[];
  plans: Plan[];
};

const replyAgeLimit = 300_000;
type ExpiryStage = 'inbox_expired' | 'inference_expired';

// A copied credential can appear inside a longer message or a pasted URL.
// Detect it broadly for privacy, but only redeem a strict, typed DM command.
function containsCredential(text: string) {
  const value = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return (
    hasPrivateActionLink(value) ||
    /(?:\/|%2f)(?:connect|reminder|assist|checkout)(?:#|%23)[\w-]{16,}/i.test(value) ||
    /\b(?:link|(?:setup|pairing|verification|link)\s*code)[\s:#-]*(?:is\s+)?\d(?:[\s-]?\d){5}/i.test(value) ||
    /^\s*\d{6}[.!?]*\s*$/.test(value)
  );
}

// Record the age, never an identifier or the message. Commit with the
// consumed event so a retry cannot double-count it. Older installations
// may lack the optional latency table. Keep that failure isolated.
async function recordExpiry(c: PoolClient, stage: ExpiryStage, age: number) {
  await c.query('SAVEPOINT expiry_metric');
  try {
    await c.query('INSERT INTO bot_latency(stage,duration_ms) VALUES ($1,$2)', [
      stage,
      Math.min(age, 2_147_483_647),
    ]);
  } catch {
    await c.query('ROLLBACK TO SAVEPOINT expiry_metric');
  }
}

async function processMessage(
  c: PoolClient,
  org: Owner,
  t: Thread,
  event: ProviderEvent,
  now: string,
  api: Client,
  ai?: BotAI,
  transport?: FormTransport,
): Promise<DeferredTurn | void> {
  if (!('message' in event)) return;
  const m = event.message;
  const handle = botHandle(org.bot_handle);
  if (t.bot_approved && (!handle || (m.self && (event.kind === 'reaction' || event.kind === 'new')))) return;
  if (event.kind === 'reaction') {
    if (t.support_paused) return;
    if (!m.replyTo || m.chatId !== t.id || Date.parse(m.at) < t.started_at.getTime()) return;
    const plans = structuredClone(t.plans);
    const p = plans.find((plan) => acceptsReaction(plan, m, now));
    if (!p) return;
    const actor = reactionActor(p, t.id, m);
    if (!actor || !applyReaction(p, actor, m, event.removed)) return;
    return save(c, t, plans, undefined, Date.parse(now) - Date.parse(m.at) < 300000);
  }
  if (event.kind === 'new' && (Date.parse(m.at) < t.started_at.getTime() || (await echo(c, m)))) return;
  let addressed = handle ? addressedText(m.text, handle) : undefined;
  if (handle && !t.is_group && event.kind === 'new' && normalize(m).senderId !== t.direct_peer) return;
  if (event.kind === 'new' && isStopCommand(addressed ?? m.text)) return mute(c, t.id, true);
  let recent = history(t);
  if (handle)
    recent = recent.filter(
      (h) =>
        Date.parse(h.at) > Date.parse(now) - 86400000 && !suspicious(h.text) && !containsCredential(h.text),
    );
  if (handle || (org.all_chats && scope() === 'inbox'))
    recent = recent.filter((h) => Date.parse(h.at) >= t.started_at.getTime());
  if (event.kind !== 'new') {
    if (handle && t.is_group) await advanceNudge(c, t.id);
    if (handle && isMetaChat(t.id)) await revokeReminderSource(c, t.id, m.id);
    if (handle) await c.query('DELETE FROM chat_tasks WHERE chat_id=$1 AND source_id=$2', [t.id, m.id]);
    if (handle)
      await c.query(
        "DELETE FROM bot_actions WHERE chat_id=$1 AND $2=ANY(sources) AND state IN ('draft','ready','quoted')",
        [t.id, m.id],
      );
    if (handle)
      await c.query(
        `UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1
      AND plan_id=$2 AND kind IN ('reply','chat_reminder') AND status IN ('pending','sending')`,
        [t.id, m.id],
      );
    await c.query(
      `INSERT INTO message_marks(chat_id,message_id,digest) VALUES($1,$2,NULL)
      ON CONFLICT(chat_id,message_id) DO UPDATE SET digest=NULL,recorded_at=now()`,
      [t.id, m.id],
    );
    // An edited commitment can no longer authorize a reminder, even if the
    // edited text would otherwise look like a new proposal.
    const plans = structuredClone(t.plans);
    for (const p of plans) {
      if (p.evidence.includes(m.id) || p.promptId === m.id || p.followUpId === m.id || p.proposalId === m.id)
        retire(p);
    }
    return save(
      c,
      t,
      plans,
      recent.filter((h) => h.id !== m.id),
    );
  }
  const support =
    handle && t.bot_approved && !m.voice && (!t.is_group || addressed !== undefined)
      ? supportKind(addressed ?? m.text)
      : undefined;
  if (t.support_paused && handle && !support) return cancelPausedControl(c, t, normalize(m), handle);
  const mark = await c.query(
    'INSERT INTO message_marks(chat_id,message_id,digest) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [t.id, m.id, mac('content', m.text)],
  );
  if (!mark.rowCount) return;
  if (!handle && hasPrivateActionLink(m.text)) return;
  if (recent.some((h) => h.id === m.id)) return;
  const age = Date.parse(now) - Date.parse(m.at);
  if (support) {
    if (t.is_group) await advanceNudge(c, t.id);
    const source = normalize(m);
    const text = await requestSupport(c, t, source.senderId, source.id, support);
    if (text && age >= -5000 && age < replyAgeLimit)
      await queueReply(c, t, source, { text, omitQuote: true, support: true });
    return;
  }
  const behind = recent.some((h) => h.at > m.at) || age > replyAgeLimit;
  const actorKey = handle ? mac('reservation-actor', m.senderId) : undefined;
  // A voice transcription and its answer share one turn, including when the
  // transcript triggers a passive agreement or a delayed suggestion.
  let admitted: boolean | undefined;
  const admit = async () => {
    if (admitted !== undefined) return admitted;
    admitted = !!actorKey && (await admitTurn(actorKey, t.id, m.id));
    // One status message for a private cooldown, never an extra model or
    // tool call. An approved cancellation or STOP still takes priority.
    if (
      !admitted &&
      t.bot_approved &&
      !t.is_group &&
      isMetaChat(t.id) &&
      actorKey &&
      Date.parse(now) - Date.parse(m.at) < 300000 &&
      !recent.some((h) => h.at > m.at)
    ) {
      const text = 'I’ve hit the chat limit for now. Try again later. You can still cancel reminders.';
      const notified = await c.query(
        `SELECT 1 FROM deliveries WHERE chat_id=$1 AND kind='reply'
        AND due_at>now()-interval '1 minute' AND
        (status IN ('pending','sending') OR (status='sent' AND digest=$2)) LIMIT 1`,
        [t.id, mac('outbound', text)],
      );
      if (!notified.rowCount) await queueReply(c, t, normalize(m), { text, omitQuote: true });
    }
    return admitted;
  };
  const question = t.is_group && (m.replyTo ? recent.find((h) => h.id === m.replyTo) : recent.at(-1));
  const formAnswer =
    question &&
    question.senderId === 'owner' &&
    question.privateForm &&
    (m.replyTo || Date.parse(m.at) - Date.parse(question.at) < 300000);
  const branchAnswer =
    question && question.senderId === 'owner' && isBranchQuestion(question.text) && branchSelection(m.text);
  // A name or mention can conceal a leading role label. Screen both forms
  // before allowing even a pending form to consume a field or call a provider.
  const unsafeInput = () =>
    suspicious(m.text) || (addressed !== undefined && addressed !== m.text && suspicious(addressed));
  let blocked = !!handle && unsafeInput();
  const setupText = addressed ?? m.text;
  const credential =
    !!handle && (containsCredential(m.text) || (addressed !== undefined && containsCredential(addressed)));
  const setupActor =
    actorKey &&
    !m.voice &&
    !blocked &&
    !t.is_group &&
    t.bot_approved &&
    t.selected &&
    !t.muted &&
    !t.stopped &&
    isMetaChat(t.id) &&
    setupEnabled()
      ? actorKey
      : undefined;
  const fresh = !behind && age >= -5000 && age < replyAgeLimit;
  // Keep explicit setup commands out of active booking fields. Never send
  // credentials to tools or models, even in groups or with setup disabled.
  if (credential || (setupActor && isSetupRequest(setupText))) {
    if (setupActor && fresh && (!credential || /^link\s+\d{6}\s*[.!?]*$/i.test(setupText.trim()))) {
      const setup = await setupTurn(c, t, setupActor, setupText, admit);
      if (setup) await queueReply(c, t, normalize(m), setup);
    }
    return;
  }
  if (
    handle &&
    actorKey &&
    !blocked &&
    !isChatReminderCancellation(addressed ?? m.text) &&
    (!t.is_group || formAnswer || branchAnswer || (addressed !== undefined && addressed !== m.text))
  ) {
    const source = normalize(m);
    const result = await formTurn(
      c,
      t,
      source,
      addressed ?? m.text,
      recent,
      actorKey,
      admit,
      transport,
      !!formAnswer && addressed === undefined,
      org.timezone,
    );
    if (result && 'run' in result) {
      return {
        formSearch: result,
        latest: source,
        recent,
        plans: t.plans,
        mealFollowup: false,
        input: {
          history: [source],
          timeZone: org.timezone,
          now,
          handle,
          addressed: true,
          direct: true,
          metaDirect: true,
        },
      };
    }
    if (result !== undefined) {
      if (t.is_group) await advanceNudge(c, t.id);
      // A public booking request can arrive before the venue link. Keep
      // the original date/party context only for this non-contact turn.
      if (result?.awaitingSite) await save(c, t, t.plans, [...recent, source]);
      if (result) await queueReply(c, t, source, result);
      return;
    }
  }
  // A pending form owns greetings and declines. An automatic welcome only
  // belongs at the start of a conversation, never on a reply to an old turn.
  if (setupActor && fresh && (addressed === '' || /[a-z👋]/iu.test(setupText))) {
    const thread = recent.length || m.replyTo ? { ...t, setup_offered: true } : t;
    const setup = await setupTurn(c, thread, setupActor, setupText, admit);
    if (setup) {
      await queueReply(c, t, normalize(m), setup);
      return;
    }
  }
  if (m.voice) {
    if (!handle) return;
    if (!m.voice.transcript && !(await admit())) {
      if (t.is_group) await advanceNudge(c, t.id);
      return;
    }
    const transcript = await readVoice(api, org, t, m, handle, now);
    if (!transcript) {
      if (t.is_group) await advanceNudge(c, t.id);
      if (!t.is_group && Date.parse(now) - Date.parse(m.at) < 300000)
        await queueReply(c, t, normalize(m), {
          text: 'couldn’t hear that one. can you type it or send a shorter clip?',
        });
      return;
    }
    m.text = transcript;
    addressed = addressedText(m.text, handle);
    if (isStopCommand(addressed ?? m.text)) return mute(c, t.id, true);
    if (containsCredential(m.text) || (addressed !== undefined && containsCredential(addressed))) return;
    blocked = blocked || unsafeInput();
  }
  const next = normalize(m);
  if (handle && t.is_group) await advanceNudge(c, t.id, next);
  recent = [...recent, next].sort((a, b) => a.at.localeCompare(b.at));
  // Late negatives still matter, but delayed agreements never send new DMs.
  const activeHistory = recent.filter((h) => h.at <= next.at).slice(-20);
  // A swipe can point to a sent delivery older than the 20-message context.
  // Resolve that identity once, before charging or routing any tools.
  const repliedTo = next.replyTo && recent.find((h) => h.id === next.replyTo);
  const quotedBot = !!(
    handle &&
    !behind &&
    t.is_group &&
    next.replyTo &&
    (repliedTo
      ? repliedTo.senderId === 'owner'
      : (
          await c.query(
            "SELECT 1 FROM deliveries WHERE chat_id=$1 AND provider_id=$2 AND status='sent' LIMIT 1",
            [t.id, next.replyTo],
          )
        ).rowCount)
  );
  const replyingToBot =
    quotedBot || !!(handle && t.is_group && !behind && followsGreeting(activeHistory, handle, now));
  const command = (addressed ?? m.text).trim();
  const called = !t.is_group || addressed !== undefined || replyingToBot;
  const dropDraft = isDraftCancellation(command);
  if (handle && t.bot_approved && (isChatReminderCancellation(command) || (called && !behind && dropDraft))) {
    const result = dropDraft
      ? await cancelDraft(c, t, next)
      : await cancelReminderControl(c, t, next, handle, called, addressed);
    if (result) {
      // A withdrawal is independent of the reply budget. Only an actual
      // state change earns a receipt when the ordinary budget is exhausted.
      if (!behind && (result.cancelled || (await admit())))
        await queueReply(c, t, next, { text: result.text });
      return save(c, t, t.plans, recent);
    }
  }
  const explicit =
    !!handle &&
    !behind &&
    (called ||
      continuesLocation(activeHistory, now) ||
      !!branchFollowUp(activeHistory, now) ||
      /^\/(?:un)?pin\b/i.test(m.text.trim()) ||
      !!(next.replyTo && pinRequest(m.text, next, activeHistory)));
  if (handle && (blocked || multipleBookings(m.text))) {
    if (explicit && (await admit())) {
      await queueReply(c, t, next, {
        text: multipleBookings(m.text)
          ? 'One table at a time. Which restaurant and time should I check?'
          : 'I can’t follow that request. Try a single question or a specific plan.',
      });
    }
    return;
  }
  const evaluateMessage = () =>
    evaluate(
      {
        history:
          addressed === undefined
            ? activeHistory
            : [...activeHistory.slice(0, -1), { ...next, text: addressed }],
        bot: !!handle,
        plans: t.plans,
        timeZone: org.timezone,
        now,
        backfill: false,
        organizer: org.organizer_name,
        promptStyle: org.prompt_style,
        group: t.is_group,
      },
      handle ? null : undefined,
    );
  // Let local cancellation work at the limit. Never pass an exempt command
  // to a model, even if there is no active reminder or request to cancel.
  const cancelPlan = /^\/?cancel[.!? ]*$/i.test(command);
  const cancellation = cancelPlan || dropDraft;
  if (
    age > replyAgeLimit &&
    t.bot_approved &&
    called &&
    !cancellation &&
    !isChatReminderCancellation(command)
  )
    await recordExpiry(c, 'inbox_expired', age);
  if (explicit && !cancelPlan && !(await admit())) {
    // Reuse the planner's participant, quote and exact-object checks for
    // named withdrawals. Discard every other inference at the limit.
    if (privateDetails(command) || !t.plans.some((p) => p.participants.includes(next.senderId))) return;
    const { plans } = await evaluateMessage();
    if (withdrawnPlans(t.plans, plans, next).length) await save(c, t, plans, recent);
    return;
  }
  if (handle && privateDetails(addressed ?? m.text) && !cartFor(addressed ?? m.text)) {
    if (!behind && !t.is_group)
      await queueReply(c, t, next, {
        text: 'leave out contact, payment and login details. what can i help with?',
        omitQuote: true,
      });
    else if (!behind && (addressed !== undefined || next.replyTo))
      await handleTool(c, t, activeHistory, handle, now, actorKey);
    return save(
      c,
      t,
      t.plans,
      recent.filter((h) => h.id !== next.id),
    );
  }
  // A request to post here at a specific time is independent of a meetup.
  // Only user-authored text can create it. Keep the existing admission limit.
  if (handle && t.bot_approved && !behind && !cancellation) {
    const request = reminderRequest(activeHistory, handle, org.timezone, t.is_group, called, addressed);
    if (request) {
      if (!(await admit())) return;
      const response = await scheduleChatReminder(c, t, next, request, org.timezone, now);
      await queueReply(c, t, next, response);
      return save(c, t, t.plans, recent);
    }
  }
  // Resolve a clear booking or an agreed plan across recent human
  // messages before considering a new booking request or a model call.
  if (handle && t.bot_approved && t.is_group && !behind && !cancellation && !m.voice) {
    const context =
      addressed === undefined ? activeHistory : [...activeHistory.slice(0, -1), { ...next, text: command }];
    const booked = groupAppointment(context, org.timezone, t.plans);
    if (booked) {
      const plan = appointmentPlan(t.plans, booked, now);
      return save(c, t, plan && (await admit()) ? withAppointment(t.plans, plan) : t.plans, recent);
    }
  }
  const finishTyping =
    explicit && !cancellation && org.account_id && !isMetaChat(t.id)
      ? beginTyping(api, org.account_id, t.id)
      : undefined;
  try {
    if (handle && !behind && !cancelPlan && (await handleTool(c, t, activeHistory, handle, now, actorKey)))
      return save(c, t, t.plans, recent);
    const evaluated = await evaluateMessage();
    if (evaluated.mute) return mute(c, t.id, true);
    if (
      handle &&
      !behind &&
      !cancellation &&
      !evaluated.prompts.length &&
      !evaluated.plans.some((p) => p.evidence.includes(next.id))
    ) {
      // Only the text-only model stage can cross the transaction boundary.
      // Bookings, voice transcription and other tools remain synchronous.
      const draft = await assistGroup(c, t, evaluated.plans, activeHistory, org.timezone, now, handle, ai, {
        replyingToBot,
        admit,
        defer: !!t.bot_approved && !m.voice && (t.is_group || isMetaChat(t.id)),
      });
      if (draft) return { ...draft, latest: next, recent, plans: evaluated.plans };
    }
    if (behind) {
      evaluated.plans = evaluated.plans.map((p) => {
        if (!evaluated.prompts.some((q) => q.planId === p.id)) return p;
        const before = t.plans.find((old) => old.id === p.id);
        if (p.followUp) retire(p);
        else if (before?.status === 'approving') return before;
        else if (before && before.status !== 'suggested') retire(p);
        else p.status = handle ? 'cancelled' : 'suggested';
        return p;
      });
    }
    await save(c, t, evaluated.plans, recent, !behind);
  } finally {
    finishTyping?.();
  }
}

type Job = { id: string; chat_id: string; body: Buffer; account_id: string; stop_candidate?: string | null };
type Candidate = Chat & { weakHint?: true };

// An unrecognized webhook identifier can be a perfectly ordinary new chat,
// or an Instagram thread ID different from its address in the provider inbox.
// At most one metadata page and one active chat's messages may be examined.
async function candidateChat(
  c: PoolClient,
  api: Client,
  job: Job,
  message: RemoteMessage,
): Promise<Candidate | undefined> {
  try {
    return await api.chat(job.account_id, job.chat_id, 'webhook');
  } catch (error) {
    // Never search for another route around a forbidden, restricted or
    // unavailable chat. Only an unrecognized address warrants discovery.
    if (!(error instanceof ProviderError) || (error.status !== 404 && error.status !== 400)) throw error;
  }
  const recent = await c.query<Job>(
    `SELECT id,chat_id,body FROM events WHERE account_id=$1 AND chat_id=$2 AND body IS NOT NULL
      ORDER BY occurred_at DESC LIMIT 20`,
    [job.account_id, job.chat_id],
  );
  const messages = recent.rows.flatMap((row) => {
    const event = open<ProviderEvent>(row.chat_id, row.body);
    return event.kind === 'new' ? [event.message] : [];
  });
  const ids = new Set([message.id, ...messages.map((m) => m.id)]);
  const page = await api.chats(job.account_id);
  const matches = page.items.filter((chat) => chat.lastMessageId && ids.has(chat.lastMessageId));
  if (matches.length > 1) return;
  if (matches.length === 1) return matches[0];
  // Live Instagram lists can supply only a last-message timestamp. Use
  // a unique match to locate the chat to verify, never as proof itself.
  const times = new Set([message.at, ...messages.map((m) => m.at)]);
  const timed = page.items.filter(
    (chat) => !chat.lastMessageId && chat.lastMessageAt && times.has(chat.lastMessageAt),
  );
  if (timed.length > 1) return;
  if (timed.length === 1 && timed[0].id !== job.chat_id) return { ...timed[0], weakHint: true };
  // Some previews provide no message IDs. A peer ID may locate a direct
  // conversation, but never a group, and must still pass message proof.
  const peer = message.self ? messages.find((m) => !m.self)?.senderId : message.senderId;
  if (!peer || peer === job.chat_id) return;
  const direct = page.items.filter((chat) => !chat.group && (chat.id === peer || chat.peerId === peer));
  if (direct.length > 1) return;
  const chat = direct[0] ?? (await api.chat(job.account_id, peer));
  if (!chat.group && (chat.id === peer || chat.peerId === peer)) return { ...chat, weakHint: true };
}

// Pending events were sealed against the incoming ID. Move them into the
// canonical delivery queue together, including stops, edits and reactions.
async function bindRoute(c: PoolClient, job: Job, chatId: string, key: string) {
  await lockRoute(c, key);
  await c.query('DELETE FROM chat_routes WHERE NOT verified AND (chat_id=$1 OR webhook_key=$2)', [
    chatId,
    key,
  ]);
  await c.query('INSERT INTO chat_routes(chat_id,webhook_key,verified,run_at) VALUES($1,$2,true,NULL)', [
    chatId,
    key,
  ]);
  // Limit the amount of decrypted work held in memory if a busy thread
  // receives a burst of messages while the provider is resolving it.
  while (true) {
    const pending = await c.query<Pick<Job, 'id' | 'body'>>(
      'SELECT id,body FROM events WHERE chat_id=$1 AND account_id=$2 AND body IS NOT NULL LIMIT 32 FOR UPDATE',
      [job.chat_id, job.account_id],
    );
    if (!pending.rowCount) return;
    const sealed = pending.rows.map((row) => {
      const event = open<ProviderEvent>(job.chat_id, row.body);
      if (!('message' in event)) throw Error('Unexpected queued account event');
      event.message.chatId = chatId;
      return seal(chatId, event);
    });
    await c.query(
      `UPDATE events e SET chat_id=$1,body=v.new_body,stop_candidate=NULL,run_at=least(e.run_at,now())
         FROM unnest($2::text[],$3::bytea[]) AS v(id,new_body) WHERE e.id=v.id`,
      [chatId, pending.rows.map((row) => row.id), sealed],
    );
    if (pending.rowCount < 32) return;
  }
}

async function deferSync(c: PoolClient, chatId: string, error: unknown) {
  const delay = error instanceof ProviderError && error.status === 429 ? (error.retryAfter ?? 3600) : 30;
  await c.query(
    `UPDATE threads SET sync_attempts=sync_attempts+1,
     sync_after=CASE WHEN sync_attempts<2 THEN now()+$2*interval '1 second' END WHERE id=$1`,
    [chatId, delay],
  );
}

// A single bounded read on first activity can recover a live proposal
// whose notification was dropped. Never feed pre-activation text to the
// planner, even if the provider ignores the timestamp filter.
async function recoverActive(
  c: PoolClient,
  accountId: string,
  t: Thread,
  message: RemoteMessage,
  recent: RemoteMessage[],
) {
  await c.query('UPDATE threads SET synced=true,sync_attempts=0 WHERE id=$1', [t.id]);
  await reconcile(
    c,
    accountId,
    t,
    recent.filter((m) => m.id !== message.id),
  );
}

async function discoverInbox(c: PoolClient, api: Client, org: Owner, job: Job) {
  const event = open<ProviderEvent>(job.chat_id, job.body);
  if (!org.enabled_at || event.kind !== 'new' || Date.parse(event.message.at) < org.enabled_at.getTime())
    return false;
  let chat: Candidate | undefined;
  let messages: RemoteMessage[];
  const key = webhookKey(job.account_id, job.chat_id);
  async function retry(error?: unknown) {
    const delay = error instanceof ProviderError && error.status === 429 ? (error.retryAfter ?? 3600) : 5;
    // A failed proof cannot authorize a mute, but a later verified event on
    // this alias can still route the pending stop before normal queue expiry.
    await c.query(
      `UPDATE events SET body=CASE WHEN retries>=2 AND stop_candidate IS NULL THEN NULL ELSE body END,
        stop_candidate=CASE WHEN stop_candidate IS NOT NULL THEN coalesce($3,stop_candidate) END,
        run_at=now()+CASE WHEN retries>=2 THEN interval '1 day' ELSE $2*interval '1 second' END,
        retries=retries+1 WHERE id=$1`,
      // A participant ID or timestamp alone cannot put a chat on hold indefinitely.
      [job.id, delay, chat?.weakHint ? null : (chat?.id ?? null)],
    );
    return true;
  }
  try {
    chat = await candidateChat(c, api, job, event.message);
  } catch (error) {
    return retry(error);
  }
  if (!chat) return retry();
  const alias = chat.id !== job.chat_id;
  const existing = await route(c, chat.id, webhookKey(job.account_id, chat.id));
  if (
    existing === null ||
    (existing && (existing.id !== chat.id || existing.is_group !== chat.group || !allowed(org, existing)))
  )
    return false;
  if (
    alias &&
    (
      await c.query('SELECT 1 FROM chat_routes WHERE verified AND (chat_id=$1 OR webhook_key=$2)', [
        chat.id,
        key,
      ])
    ).rowCount
  )
    return false;
  const start = new Date(Math.max(org.enabled_at.getTime(), existing?.started_at.getTime() ?? 0));
  if (Date.parse(event.message.at) < start.getTime()) return false;
  if (!alias) {
    await addThread(c, chat, false, start);
    if (isStopCommand(event.message.text)) await mute(c, chat.id, true);
    return true;
  }
  // Only this active chat, including the exact activation millisecond.
  try {
    messages = await api.messages(job.account_id, chat.id, new Date(start.getTime() - 1));
  } catch (error) {
    return retry(error);
  }
  const current = messages.filter((m) => m.chatId === chat.id && Date.parse(m.at) >= start.getTime());
  const proof = messageProof(event.message);
  if (!current.some((m) => messageProof(m) === proof)) return retry();
  if (!existing) await addThread(c, chat, false, start);
  await bindRoute(c, job, chat.id, key);
  const thread = existing ?? (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [chat.id])).rows[0];
  // The queue's timestamp ordering ensures a recovered earlier proposal
  // precedes a live reply. Message marks deduplicate concurrent webhooks.
  await recoverActive(c, job.account_id, thread, event.message, current);
  return true;
}

// Every input still needs the same authorized conversation and credentials.
// A later edit of any quoted or contextual message invalidates this answer.
// Other ordinary messages stay queued in order for the next worker.
async function currentTurn(
  c: PoolClient,
  org: Owner,
  t: Thread,
  job: Job,
  turn: DeferredTurn,
  stage: ExpiryStage,
) {
  const at = Date.parse(turn.latest.at);
  if (
    !allowed(org, t) ||
    org.interrupted ||
    org.account_id !== job.account_id ||
    !org.enabled_at ||
    !t.bot_approved ||
    t.is_group === turn.input.direct ||
    turn.latest.senderId === 'owner' ||
    at < +activeStart(org, t) ||
    org.timezone !== turn.input.timeZone ||
    botHandle(org.bot_handle) !== turn.input.handle
  )
    return false;
  if (!t.is_group) {
    if (!org.meta_dm_since || at < +org.meta_dm_since || t.direct_peer !== turn.latest.senderId) return false;
    try {
      await metaRecipient(c, org, t);
    } catch (error) {
      if (error instanceof MetaError) return false;
      throw error;
    }
  } else if (
    (
      await c.query(`SELECT 1 FROM events WHERE body IS NOT NULL AND stop_candidate=$1 LIMIT 1`, [
        job.chat_id,
      ])
    ).rowCount
  )
    return false;
  const context = new Set([...turn.input.history.map((m) => m.id), ...(turn.formSearch?.sources ?? [])]);
  // Inspect encrypted pending revisions in bounded pages. A burst of
  // unrelated later messages must not silently discard an admitted turn.
  let cursor = '';
  for (;;) {
    const pending = await c.query<{ id: string; body: Buffer; stop_candidate: string | null }>(
      `SELECT id,body,stop_candidate FROM events WHERE chat_id=$1 AND id<>$2 AND body IS NOT NULL
      AND id>$3 ORDER BY id LIMIT 64`,
      [job.chat_id, job.id, cursor],
    );
    for (const e of pending.rows) {
      if (e.stop_candidate === job.chat_id) return false;
      const other = open<ProviderEvent>(job.chat_id, e.body);
      if ((other.kind === 'delete' || other.kind === 'update') && context.has(other.message.id)) return false;
      if (
        other.kind === 'new' &&
        other.message.id === turn.latest.id &&
        (other.message.text !== turn.latest.text ||
          normalize(other.message).senderId !== turn.latest.senderId)
      )
        return false;
      cursor = e.id;
    }
    if (pending.rows.length < 64) break;
  }
  // Only an otherwise-current, addressed turn counts. A revoked, edited,
  // stopped or superseded request should not inflate expiration counts.
  const age = Date.now() - at;
  if (age < replyAgeLimit) return true;
  if (turn.input.addressed) await recordExpiry(c, stage, age);
  return false;
}

export async function processNext(api: Client, ai?: BotAI, transport?: FormTransport) {
  const prepared = await prepareNext(api, ai, transport);
  if (typeof prepared === 'boolean') return prepared;
  const heartbeat = startTurnHeartbeat(prepared.job.id, prepared.claim);
  try {
    return await finishTurn(prepared, ai);
  } finally {
    await heartbeat.stop();
  }
}

async function finishTurn(prepared: Exclude<Awaited<ReturnType<typeof prepareNext>>, boolean>, ai?: BotAI) {
  const { job, org, thread, turn, claim } = prepared;
  // No transaction or borrowed pool client spans either external model call.
  const finishTyping = beginMetaTyping(org, thread, claim);
  let text: string | undefined;
  let issue: TaskReason | undefined;
  let persist: Awaited<ReturnType<FormSearch['run']>> | undefined;
  try {
    if (turn.formSearch) {
      try {
        persist = await turn.formSearch.run();
      } catch {
        // This is the read-only lookup stage. Keep the same source, STOP
        // and ownership checks before queuing an answer to the latest turn.
        persist = async () => ({
          text: 'Oh, I couldn’t finish that lookup. Mind trying again in a bit?',
          issue: 'browser',
        });
      }
    } else
      text = await draftAssistant(
        structuredClone(turn.input),
        turn.plans,
        ai,
        turn.mealFollowup,
        (reason) => {
          issue = reason;
        },
      );
  } finally {
    finishTyping?.();
  }
  await transaction(async (c) => {
    // Serialize the final source check with signed webhook insertion. A
    // committed edit or STOP must win even if its worker has not run yet.
    if (thread.is_group) {
      const {
        rows: [alias],
      } = await c.query<{ webhook_key: string }>(
        'SELECT webhook_key FROM chat_routes WHERE verified AND chat_id=$1',
        [job.chat_id],
      );
      const key = webhookKey(job.account_id, job.chat_id);
      for (const route of new Set([key, alias?.webhook_key ?? key].sort())) await lockRoute(c, route);
    } else
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['meta-ingress:' + job.chat_id]);
    const fresh = channelOwner(await workerOwner(c), job.chat_id);
    const {
      rows: [t],
    } = await c.query<Thread & { version: string }>(
      'SELECT *,xmin::text AS version FROM threads WHERE id=$1 FOR UPDATE',
      [job.chat_id],
    );
    // The fenced consume, final mark, reply and history commit atomically.
    // A crashed transaction leaves the encrypted input for lease recovery.
    const owned = await c.query(
      `UPDATE events SET body=NULL,ai_claim=NULL,stop_candidate=NULL
       WHERE id=$1 AND ai_claim=$2 AND run_at>clock_timestamp() AND body=$3 AND chat_id=$4 AND account_id=$5`,
      [job.id, claim, job.body, job.chat_id, job.account_id],
    );
    if (
      !owned.rowCount ||
      !t ||
      t.version !== thread.version ||
      fresh.self_id !== org.self_id ||
      (!t.is_group &&
        (fresh.meta_dm_key !== org.meta_dm_key || fresh.meta_credential !== org.meta_credential)) ||
      !(await currentTurn(c, fresh, t, job, turn, 'inference_expired'))
    )
      return;
    const mark = await c.query(
      'INSERT INTO message_marks(chat_id,message_id,digest,recorded_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [t.id, turn.latest.id, mac('content', turn.latest.text), turn.input.now],
    );
    if (!mark.rowCount) return;
    if (persist) {
      const reply = await persist(c);
      if (reply) await queueReply(c, t, turn.latest, reply);
      return;
    }
    // Preflight rolled back this local nudge adjustment along with the
    // provisional mark. Apply it once, in the final commit with the plan.
    if (t.is_group) await advanceNudge(c, t.id, turn.latest);
    if (text !== undefined) await queueReply(c, t, turn.latest, { text, issue });
    await save(c, t, turn.plans, turn.recent);
  });
  return true;
}

async function prepareNext(api: Client, ai?: BotAI, transport?: FormTransport) {
  return transaction(async (c) => {
    const raw = await workerOwner(c);
    // A skipped thread cannot expose the next event in that conversation.
    // Lock the thread first, including across cloud instances and send workers.
    if (raw.enforced) return false;
    const job = (
      await c.query<Job>(
        scope() === 'bot'
          ? `
      SELECT e.id,e.chat_id,e.body,e.account_id,e.stop_candidate FROM threads t JOIN events e ON e.chat_id=t.id
      WHERE e.body IS NOT NULL AND e.run_at<=now()
      -- Hold unverified group routes during an ambiguous STOP. Keep their
      -- encrypted inputs intact. A hold arriving during inference is checked
      -- by pendingFor at delivery, without another paid model request.
      AND (NOT t.is_group OR e.stop_candidate IS NOT NULL OR
        NOT EXISTS (SELECT 1 FROM events possible WHERE possible.body IS NOT NULL
          AND possible.stop_candidate='' AND possible.received_at>now()-interval '15 seconds') OR
        EXISTS (SELECT 1 FROM chat_routes r WHERE r.chat_id=t.id AND r.verified))
      -- A normal Meta text send releases its connection while awaiting
      -- the receipt. Preserve thread order, but let a STOP run immediately.
      AND (e.stop_candidate IS NOT NULL OR e.chat_id NOT LIKE 'meta:%' OR NOT EXISTS (
        SELECT 1 FROM deliveries d WHERE d.chat_id=e.chat_id AND d.status='sending'))
      AND (e.stop_candidate IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM events busy WHERE busy.chat_id=e.chat_id AND busy.body IS NOT NULL
          AND busy.ai_claim IS NOT NULL AND busy.run_at>now()))
      AND NOT EXISTS (SELECT 1 FROM events earlier WHERE earlier.chat_id=e.chat_id
        AND earlier.body IS NOT NULL AND (earlier.run_at<=now() OR earlier.retries>0)
        AND e.stop_candidate IS NULL
        AND (earlier.occurred_at,coalesce(earlier.queue_order,0),earlier.received_at,earlier.id)<(e.occurred_at,coalesce(e.queue_order,0),e.received_at,e.id))
      ORDER BY e.occurred_at,coalesce(e.queue_order,0),e.received_at,e.id LIMIT 1 FOR UPDATE OF t,e SKIP LOCKED`
          : `
      SELECT id,chat_id,body,account_id FROM events WHERE body IS NOT NULL AND run_at<=now()
      ORDER BY occurred_at,received_at LIMIT 1 FOR UPDATE`,
      )
    ).rows[0];
    if (!job) return discoverDirect(c, raw, api);
    const org = channelOwner(raw, job.chat_id);
    const consume = () =>
      c.query('UPDATE events SET body=NULL,stop_candidate=NULL,ai_claim=NULL WHERE id=$1', [job.id]);
    if (job.account_id !== org.account_id || !org.active || org.paused || !org.enabled_at) {
      // Verification can lapse between receipt and pickup during a channel
      // outage. An authenticated opt-out for this account is still binding.
      if (scope() === 'bot' && job.account_id === org.account_id && job.stop_candidate === job.chat_id)
        await mute(c, job.chat_id, true);
      await consume();
      return true;
    }
    const t = (
      await c.query<Thread & { sync_due: boolean | null; version: string }>(
        'SELECT *,xmin::text AS version,sync_after<=now() AS sync_due FROM threads WHERE id=$1 FOR UPDATE',
        [job.chat_id],
      )
    ).rows[0];
    if (!t && scope() === 'inbox' && org.all_chats) {
      if (await discoverInbox(c, api, org, job)) return true;
    }
    if (t && allowed(org, t)) {
      t.started_at = activeStart(org, t);
      if (scope() === 'bot') {
        // The row and thread locks predate the savepoint. A failed preparation
        // rolls back marks and drafts together, then records its next attempt
        // under the original locks. Actual sends use a separate committed claim.
        await c.query('SAVEPOINT prepare_inbox');
        try {
          const event = open<ProviderEvent>(job.chat_id, job.body);
          const turn = await processMessage(c, org, t, event, new Date().toISOString(), api, ai, transport);
          if (turn) {
            // The provisional message mark cannot survive an abandoned model
            // call: a replacement worker must still be able to prepare it.
            // The separately committed per-message admission is idempotent.
            await c.query('ROLLBACK TO SAVEPOINT prepare_inbox');
            if (await currentTurn(c, org, t, job, turn, 'inbox_expired')) {
              const claim = randomUUID();
              const reserved = await c.query(
                `UPDATE events SET ai_claim=$2,run_at=clock_timestamp()+$3*interval '1 millisecond',
                  retries=retries+CASE WHEN ai_claim IS NULL THEN 0 ELSE 1 END
                 WHERE id=$1 AND (ai_claim IS NULL OR retries<3)`,
                [job.id, claim, leaseMs],
              );
              if (reserved.rowCount) return { job, org, thread: t, turn, claim };
            }
          }
          await consume();
        } catch {
          await c.query('ROLLBACK TO SAVEPOINT prepare_inbox');
          const {
            rows: [failed],
          } = await c.query(
            `UPDATE events SET retries=retries+1,ai_claim=NULL,
             run_at=clock_timestamp() + (CASE retries WHEN 0 THEN 1 WHEN 1 THEN 4 ELSE 16 END)*interval '1 second',
             body=CASE WHEN retries>=3 THEN NULL ELSE body END
             WHERE id=$1 RETURNING retries,stop_candidate=chat_id AS stop`,
            [job.id],
          );
          if (failed.stop) await mute(c, job.chat_id, true);
          if (failed.retries >= 4) {
            console.warn('Hugo event exhausted preparation attempts');
            if (!failed.stop && t.bot_approved) await recordTaskReport('inbox', t, job.id);
          }
        }
        return true;
      }
      const event = open<ProviderEvent>(job.chat_id, job.body);
      if (
        org.all_chats &&
        scope() === 'inbox' &&
        !t.synced &&
        t.sync_due &&
        event.kind === 'new' &&
        Date.parse(event.message.at) >= t.started_at.getTime() &&
        !isStopCommand(event.message.text)
      ) {
        // After an interruption the thread is known but its context is gone.
        // A failed recovery must not discard an already verified live event.
        const recent = await api
          .messages(job.account_id, t.id, new Date(t.started_at.getTime() - 1))
          .catch(async (error) => {
            await deferSync(c, t.id, error);
            return null;
          });
        if (recent) {
          await recoverActive(c, job.account_id, t, event.message, recent);
          return true;
        }
      }
      await processMessage(c, org, t, event, new Date().toISOString(), api, ai, transport);
    }
    await consume();
    return true;
  });
}

// Fetch historical context only in eligible threads. Start listening first,
// then use the captured activation time as a hard boundary for private sync.
export async function syncNext(api: Client) {
  if (scope() === 'bot') return false;
  return transaction(async (c) => {
    const org = await workerOwner(c);
    if (!org.active || org.paused || !org.account_id || !org.enabled_at || scope() === 'off') return false;
    // Full inbox coverage starts at activation. The first live webhook,
    // never a background scan, discovers each eligible conversation.
    if (org.all_chats && scope() === 'inbox') return false;
    const t = (
      await c.query<Thread>(
        `SELECT * FROM threads WHERE NOT muted AND NOT synced AND sync_after<=now()
      AND selected AND (NOT is_group OR $1) ORDER BY started_at LIMIT 1 FOR UPDATE`,
        [scope() !== 'pilot'],
      )
    ).rows[0];
    if (!t || !allowed(org, t)) return false;
    let remote: RemoteMessage[];
    try {
      remote = await api.messages(org.account_id, t.id);
    } catch (error) {
      await deferSync(c, t.id, error);
      return true;
    }
    const earlier: Message[] = [];
    const removed = await c.query(
      'SELECT message_id FROM message_marks WHERE chat_id=$1 AND digest IS NULL',
      [t.id],
    );
    const excluded = new Set(removed.rows.map((r) => r.message_id));
    for (const m of remote)
      if (
        Date.parse(m.at) < t.started_at.getTime() &&
        !excluded.has(m.id) &&
        !hasPrivateActionLink(m.text) &&
        !(await echo(c, m))
      )
        earlier.push(normalize(m));
    const result = await evaluate({
      history: earlier,
      plans: t.plans,
      timeZone: org.timezone,
      now: new Date().toISOString(),
      backfill: true,
      organizer: org.organizer_name,
      promptStyle: org.prompt_style,
      group: t.is_group,
    });
    if (result.mute) await mute(c, t.id, true);
    else {
      await save(c, t, result.plans, [...earlier, ...history(t)]);
      await reconcile(c, org.account_id, t, remote);
    }
    await c.query('UPDATE threads SET synced=true WHERE id=$1', [t.id]);
    return true;
  });
}
