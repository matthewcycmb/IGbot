import { Temporal } from '@js-temporal/polyfill';
import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import { hasActivity, normalized } from '../planner/proposal';
import { speakerWords } from '../perspective';
import { localZone } from '../zone';
import { addressedText } from './bot-address';
import { completeReminderTime, parseChatReminder, type ChatReminderRequest } from './chat-reminder-request';
import { open, seal } from './config';
import type { Thread } from './db';
import type { BotReply } from './group-bot';
import { isMetaChat, metaWindowMs } from './meta-config';
import { calendarDmOnly, calendarLink } from './reminder-calendar';

// The name is only ever used in the text of a message in the source chat.
// The requester is a chat-scoped participant digest, never an Instagram ID.
export type ChatReminder = Pick<BotReply, 'text' | 'quoteId' | 'omitQuote'> & {
  requester: string;
  sourceAt: string;
  originalId?: string;
  // Retain the original wording for duplicate checks only when the display
  // wording differs. This lives inside the same sealed, expiring payload.
  originalText?: string;
  repeatedIds?: string[];
  repeatTimes?: string[];
  calendar?: { request: string; expires: number };
  calendarOnly?: boolean;
};
type Request = {
  action: ChatReminderRequest | { kind: 'cancel' } | { kind: 'calendar' };
  originalId?: string;
  calendar?: boolean;
};

// Require a distinct opt-in clause. "Remind me to add it to my calendar"
// describes the task and must not generate a download link.
function calendarOption(text: string) {
  const body = text.replace(
    /(?:(?:\s*[,;]\s*|\s+and\s+)add (?:this |it )?to (?:my )?calendar|\s+with (?:a )?calendar (?:alert|link)|\s+\/calendar)[.!?]*$/i,
    '',
  );
  return { body, calendar: body !== text };
}

export function isChatReminderCancellation(text: string) {
  return /^\/?(?:cancel|remove|delete) (?:my |the |that |this )?(?:chat )?reminder(?:,? please)?[.!?]*$/i.test(
    text.trim(),
  );
}

// "Remind me Ava ..." can be a restatement. Only resolve the extra
// word as a name if this person just asked for the same named task.
function restatement(history: Message[], text: string, handle: string, zone: string) {
  const latest = history.at(-1)!;
  const prior = history.slice(0, -1).findLast((m) => m.senderId === latest.senderId);
  if (!prior) return;
  const gap = Date.parse(latest.at) - Date.parse(prior.at);
  if (!(gap >= 0 && gap <= 300_000)) return;
  const original = addressedText(prior.text, handle) ?? prior.text;
  const previous = parseChatReminder(original, prior.at, zone, true);
  if (previous?.kind !== 'schedule' || previous.target === 'me' || previous.target === 'us') return;
  const named = parseChatReminder(text.replace(/\bremind\s+me\s+/i, 'remind '), latest.at, zone, true);
  if (
    named?.kind === 'schedule' &&
    named.dueAt === previous.dueAt &&
    normalized(named.target) === normalized(previous.target) &&
    normalized(named.task) === normalized(previous.task)
  )
    return named;
}

export function reminderRequest(
  history: Message[],
  handle: string,
  zone: string,
  group: boolean,
  called: boolean,
  command: string | undefined,
): Request | undefined {
  const m = history.at(-1)!;
  if (command === m.text || m.senderId === 'owner') return;
  const text = (command ?? m.text).trim();
  if (called || /^\/(?:remind|cancel reminder|calendar)\b/i.test(text)) {
    if (isChatReminderCancellation(text)) return { action: { kind: 'cancel' } };
    if (/^(?:\/calendar|calendar link|add (?:this |it )?to (?:my )?calendar)[.!?]*$/i.test(text))
      return { action: { kind: 'calendar' } };
    const { body, calendar } = calendarOption(text);
    const action = parseChatReminder(body, m.at, zone, group);
    if (group && action?.kind === 'schedule' && action.target === 'me' && /\bremind\s+me\s+/i.test(body))
      return { action: restatement(history, body, handle, zone) ?? action, calendar };
    if (action) return { action, calendar };
  }
  // A bare time belongs only to the person Hugo asked, in this chat.
  const prompt = m.replyTo ? history.find((x) => x.id === m.replyTo) : history.at(-2);
  if (!prompt?.reminderTimePrompt || prompt.senderId !== 'owner') return;
  const original = history.find((x) => x.id === prompt.replyTo);
  const age = Date.parse(m.at) - Date.parse(prompt.at);
  if (!original || original.senderId !== m.senderId || !(age >= 0 && age < 300_000)) return;
  const originalRequest = calendarOption(addressedText(original.text, handle) ?? original.text);
  const response = calendarOption(text);
  const action = completeReminderTime(originalRequest.body, response.body, m.at, zone, group);
  if (action)
    return { action, originalId: original.id, calendar: originalRequest.calendar || response.calendar };
}

function stamp(dueAt: string, at: string, zone: string) {
  const due = Temporal.Instant.from(dueAt).toZonedDateTimeISO(localZone(zone, dueAt));
  const today = Temporal.Instant.from(at).toZonedDateTimeISO(localZone(zone, at)).toPlainDate();
  const date = due.toPlainDate();
  const day = date.equals(today)
    ? 'today'
    : date.equals(today.add({ days: 1 }))
      ? 'tmr'
      : date.toLocaleString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          ...(date.year !== today.year && { year: 'numeric' }),
        });
  const clock =
    String(due.hour % 12 || 12) +
    (due.minute ? ':' + String(due.minute).padStart(2, '0') : '') +
    (due.hour < 12 ? 'am' : 'pm');
  return { day, clock };
}

async function matchingReminders(c: PoolClient, thread: Thread, latest: Message) {
  const { rows } = await c.query<{
    plan_id: string;
    reply_body: Buffer;
    source: string | null;
    due_at: Date;
  }>(
    `
    SELECT d.plan_id,d.reply_body,d.due_at,ack.plan_id AS source FROM deliveries d
    LEFT JOIN deliveries ack ON ack.chat_id=d.chat_id AND ack.provider_id=$2
      AND ack.revision=1 AND ack.kind='reply'
    WHERE d.chat_id=$1 AND d.kind='chat_reminder' AND d.status IN ('pending','sending')
      AND d.reply_body IS NOT NULL
    FOR UPDATE OF d`,
    [thread.id, latest.replyTo],
  );
  return rows.flatMap((r) => {
    const pending = open<ChatReminder>(thread.id, r.reply_body);
    const src = r.source ?? latest.replyTo;
    if (pending.requester !== latest.senderId || Date.parse(pending.sourceAt) > Date.parse(latest.at))
      return [];
    if (src && r.plan_id !== src) {
      const index = pending.repeatedIds?.indexOf(src) ?? -1;
      if (
        index === -1 ||
        Date.parse(pending.repeatTimes?.[index] ?? pending.sourceAt) > Date.parse(latest.at)
      )
        return [];
    }
    return [{ id: r.plan_id, pending, dueAt: r.due_at }];
  });
}

export async function cancelChatReminder(c: PoolClient, thread: Thread, latest: Message) {
  const mine = await matchingReminders(c, thread, latest);
  if (!mine.length) return { text: 'I can’t find a pending chat reminder from you here.', cancelled: false };
  if (mine.length > 1)
    return { text: 'Which one? Swipe to reply to my confirmation with “cancel reminder”.', cancelled: false };
  const [{ id, pending }] = mine;
  await c.query(
    `UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1
     AND ((plan_id=$2 AND kind='chat_reminder') OR (kind='reply' AND plan_id=ANY($3::text[])))
     AND status IN ('pending','sending')`,
    [thread.id, id, [id, ...(pending.repeatedIds ?? [])]],
  );
  const note = pending.calendar ? ' If you added it to Calendar, delete that copy too.' : '';
  return { text: 'Got it, cancelled that reminder.' + note, cancelled: true };
}

async function saveAlias(c: PoolClient, thread: Thread, latest: Message, id: string, saved: ChatReminder) {
  saved.repeatTimes = [
    ...(saved.repeatedIds ?? []).map((_, i) => saved.repeatTimes?.[i] ?? saved.sourceAt),
    latest.at,
  ].slice(-20);
  saved.repeatedIds = [...(saved.repeatedIds ?? []), latest.id].slice(-20);
  await c.query(
    `UPDATE deliveries SET reply_body=$3 WHERE chat_id=$1 AND plan_id=$2 AND kind='chat_reminder'`,
    [thread.id, id, seal(thread.id, saved)],
  );
}

// The acknowledgement answers the requester. When the alarm goes off the
// listener may instead be another group member, or the whole group.
export function reminderWording({ task, target, cue }: Extract<ChatReminderRequest, { kind: 'schedule' }>) {
  if (!task) return { detail: '', due: '', quote: false };
  const self = target === 'me';
  const everyone = target === 'us';
  // Only the requester can turn "I need to..." into a task for themselves.
  // For a named recipient that same sentence is a fact about somebody else.
  if (self && !cue) {
    const action = /^(?:that )?i (?:need|have) to (.+)$/i.exec(task);
    if (action) {
      task = action[1];
      cue = 'to';
    }
  }
  const clause = !cue && /^(?:that |(?:i|we)(?:\s|['’])|(?:he|she|they|it) )/i.test(task);
  const body = clause ? task.replace(/^that\s+/i, '') : task;
  // Infer the grammar before changing 'my exam' to 'your exam'. An
  // activity later in the sentence may be an object ("send soccer notes").
  const topic =
    hasActivity(task.split(' ')[0]) ||
    /^(?:my|our|the|an?|appointment|work|class|practice|flight|exam|ice cream|game night|study session|hang(?:ing)? out)\b/i.test(
      task,
    );
  const join = cue ?? (clause ? 'that' : /^not to /i.test(task) ? '' : topic ? 'about' : 'to');
  const lead = join ? join + ' ' : '';
  const ack = speakerWords(body, 'you', everyone ? 'they' : 'you');
  const recipient = self ? ack : speakerWords(body, 'they', everyone ? 'you' : 'they');
  const quote = !self && (recipient.personal || (!everyone && recipient.words !== body));
  const due =
    quote && (join === 'to' || !join) ? 'They asked you ' + lead + recipient.words + '.' : recipient.words;
  return { detail: ' ' + lead + ack.words, due, quote };
}

// The worker holds the organizer and thread locks. Both the acknowledgement
// and the future delivery commit together, keyed by the incoming message.
export async function scheduleChatReminder(
  c: PoolClient,
  thread: Thread,
  latest: Message,
  request: Request,
  zone: string,
  now: string,
): Promise<Omit<BotReply, 'quoteId'>> {
  const { action, originalId } = request;
  if (action.kind === 'cancel') return { text: (await cancelChatReminder(c, thread, latest)).text };
  if (action.kind === 'calendar') {
    if (thread.is_group) return { text: calendarDmOnly };
    const mine = (await matchingReminders(c, thread, latest)).filter((r) => +r.dueAt > Date.parse(now));
    if (!mine.length)
      return { text: 'No upcoming reminder here. Try “remind me tmr at 8am to stretch, add to calendar”.' };
    if (mine.length > 1)
      return { text: 'Which one? Swipe to reply to my confirmation with “add to calendar”.' };
    const [{ id, pending, dueAt }] = mine;
    const link = calendarLink(thread, pending, latest.id, dueAt, now);
    const text =
      pending.calendarOnly && pending.calendar?.request === latest.id
        ? 'Save this on your phone for the alert. I won’t DM you.\n' + link
        : link;
    await saveAlias(c, thread, latest, id, pending);
    return { text, reminderDueAt: dueAt.toISOString() };
  }
  if (action.kind === 'ask')
    return {
      text: action.text,
      ...(action.missingTime && !originalId && { reminderTimePrompt: true as const }),
    };
  const { dueAt, target, task } = action;
  if (!(Date.parse(dueAt) > Date.parse(now)))
    return { text: 'That time passed. What future time should I use?' };
  const { day, clock } = stamp(dueAt, latest.at, zone);
  const seconds = (Date.parse(dueAt) - Date.parse(latest.at)) / 1000;
  const when =
    Number.isInteger(seconds) && seconds < 60
      ? 'in ' + seconds + (seconds === 1 ? ' second' : ' seconds')
      : seconds === 60
        ? 'in a minute'
        : day + ' at ' + clock;
  const person = target === 'me' ? 'you' : target === 'us' ? 'everyone' : target;
  const prefix = target === 'me' ? '' : target === 'us' ? 'Everyone, ' : target + ', ';
  const { detail, due, quote } = reminderWording(action);
  const reminder = (body: string) =>
    prefix + (body ? 'quick reminder 👋\n' + body : 'here’s your ' + clock + ' reminder 👋');
  const message: ChatReminder = {
    text: reminder(due),
    ...(due !== task && { originalText: reminder(task) }),
    requester: latest.senderId,
    sourceAt: latest.at,
    quoteId: latest.id,
    originalId,
    ...(!thread.is_group || (target !== 'me' && !quote) ? { omitQuote: true } : {}),
  };
  const place = thread.is_group ? ' in this groupchat' : '';
  const details = when + ' I’ll remind ' + person + place + detail + '.';
  // A later inbound can reopen Meta's window. Only a new scheduling
  // request, never unrelated chat or a calendar opt-in, can enable a DM.
  const calendarOnly = isMetaChat(thread.id) && Date.parse(dueAt) >= Date.parse(latest.at) + metaWindowMs;
  function acknowledge(saved: ChatReminder, repeated: boolean) {
    const link = request.calendar ? calendarLink(thread, saved, latest.id, new Date(dueAt), now) : '';
    if (calendarOnly) {
      saved.calendarOnly = true;
      const why = 'I can’t DM you ' + when + '. That’s outside Instagram’s 24h window. ';
      if (!link) return why + 'Reply “add to calendar” for a phone alert.';
      return (
        why + (saved.calendar?.request === latest.id ? 'Save this on your phone for the alert.\n' : '') + link
      );
    }
    const prefix = repeated && !saved.calendarOnly ? 'Already set, ' : 'Got it, ';
    delete saved.calendarOnly;
    return prefix + details + (link ? '\n' + link : '');
  }
  // Webhook replays already share a key. Two separate messages can
  // request the very same reminder. Compare only this chat and instant,
  // inside the thread lock, keeping all text and aliases sealed.
  const pending = await c.query<{ plan_id: string; reply_body: Buffer }>(
    `SELECT plan_id,reply_body FROM deliveries WHERE chat_id=$1 AND kind='chat_reminder'
      AND due_at=$2 AND status IN ('pending','sending') AND reply_body IS NOT NULL FOR UPDATE`,
    [thread.id, dueAt],
  );
  for (const row of pending.rows) {
    const saved = open<ChatReminder>(thread.id, row.reply_body);
    if (
      saved.requester !== message.requester ||
      normalized(saved.originalText ?? saved.text) !== normalized(message.originalText ?? message.text)
    )
      continue;
    const text = acknowledge(saved, true);
    await saveAlias(c, thread, latest, row.plan_id, saved);
    return { text, reminderDueAt: dueAt };
  }
  const text = acknowledge(message, false);
  await c.query(
    `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body)
    VALUES ($1,$2,1,'chat_reminder',$3,$4) ON CONFLICT DO NOTHING`,
    [thread.id, latest.id, dueAt, seal(thread.id, message)],
  );
  return { text, reminderDueAt: dueAt };
}
