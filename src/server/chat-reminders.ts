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
import { reminderDestination, reminderEmailInvite, reminderMailAvailable } from './reminder-email';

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
  offerId?: string;
  email?: { request: string; grant: string; dueAt: string; zone: string; acknowledged?: true };
  zone?: string;
};
type Request = {
  action: ChatReminderRequest | { kind: 'cancel' } | { kind: 'calendar' | 'email' | 'decline' | 'setup' };
  originalId?: string;
  offerId?: string;
  calendar?: boolean;
  email?: boolean;
};

// Require a distinct opt-in clause. "Remind me to add it to my calendar"
// describes the task and must not generate a download link.
function deliveryOptions(text: string) {
  // A delivery instruction must be distinct from a task like “email Sam”.
  const stripped = text
    .replace(
      /^((?:(?:can|could|would|will) (?:you|u) )?(?:(?:please|pls|plz) )?\/?remind me) (?:by|via) email\b/i,
      '$1',
    )
    .replace(/(?:[,;]\s*(?:by|via) email|\s+\/email)[.!?]*$/i, '');
  const body = stripped.replace(
    /(?:(?:\s*[,;]\s*|\s+and\s+)add (?:this |it )?to (?:my )?calendar|\s+with (?:a )?calendar (?:alert|link)|\s+\/calendar)[.!?]*$/i,
    '',
  );
  return { body, calendar: body !== stripped, email: stripped !== text };
}

const stopReminderMail =
  /^\/?(?:stop|disable|cancel|turn off) (?:all )?(?:my )?(?:email reminders|reminder emails)[.!?]*$/i;
export function isChatReminderCancellation(text: string) {
  return (
    stopReminderMail.test(text.trim()) ||
    /^\/?(?:cancel|remove|delete) (?:my |the |that |this )?(?:(?:chat|email) )?reminder(?:,? please)?[.!?]*$/i.test(
      text.trim(),
    )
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

// A free-standing yes must never enable a channel. The trusted offer lives
// only in sealed history, and the pending reminder must still match it.
function channelChoice(text: string, prompt: Message | undefined, m: Message): Request | undefined {
  if (!prompt?.reminderOffer || prompt.senderId !== 'owner' || !prompt.replyTo || m.voiceKey) return;
  const age = Date.parse(m.at) - Date.parse(prompt.at);
  if (!(age >= 0 && age < 300_000)) return;
  const answer = text
    .toLowerCase()
    .replace(/[.! ]+$/, '')
    .replace(/,? (?:please|pls|thanks|thank you)$/, '')
    .replace(/^(?:yes|yeah|yea|yep|yup|sure)[, ]+/, '')
    .replace(/^(?:just|only) (?:the )?/, '')
    .replace(/ only$/, '');
  const offerId = prompt.replyTo;
  if (/^(?:no|nope|nah|neither|skip|never ?mind)$/.test(answer))
    return { action: { kind: 'decline' }, offerId };
  let choice = prompt.reminderOffer;
  if (/^(?:both|both of them|calendar and email|email and calendar)$/.test(answer)) choice = 'both';
  else if (/^(?:(?:by|via) )?email(?: me| reminder)?$/.test(answer)) choice = 'email';
  else if (/^(?:calendar(?: alert| link)?|add to calendar)$/.test(answer)) choice = 'calendar';
  else if (!/^(?:y|yes|yea|yeah|yep|yup|sure|ok|okay|sounds good|go ahead|do it|👍)$/.test(answer)) return;
  return { action: { kind: choice === 'both' ? 'email' : choice }, calendar: choice === 'both', offerId };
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
  const prompt = m.replyTo ? history.find((x) => x.id === m.replyTo) : history.at(-2);
  if (!group && called) {
    const choice = channelChoice(text, prompt, m);
    if (choice) return choice;
  }
  if (called || /^\/(?:remind|cancel reminder|calendar|email)\b/i.test(text)) {
    if (isChatReminderCancellation(text)) return { action: { kind: 'cancel' } };
    if (/^(?:\/calendar|calendar link|add (?:this |it )?to (?:my )?calendar)[.!?]*$/i.test(text))
      return { action: { kind: 'calendar' } };
    if (
      /^(?:\/email|email (?:my |that |this |the )?reminder|send (?:my |that |this |the )?reminder by email)[.!?]*$/i.test(
        text,
      )
    )
      return { action: { kind: 'email' } };
    const { body, calendar, email } = deliveryOptions(text);
    const action = parseChatReminder(body, m.at, zone, group);
    if (group && action?.kind === 'schedule' && action.target === 'me' && /\bremind\s+me\s+/i.test(body))
      return { action: restatement(history, body, handle, zone) ?? action, calendar, email };
    if (action) return { action, calendar, email };
  }
  // A bare time belongs only to the person Hugo asked, in this chat.
  if (!prompt?.reminderTimePrompt || prompt.senderId !== 'owner') return;
  const original = history.find((x) => x.id === prompt.replyTo);
  const age = Date.parse(m.at) - Date.parse(prompt.at);
  if (!original || original.senderId !== m.senderId || !(age >= 0 && age < 300_000)) return;
  const originalRequest = deliveryOptions(addressedText(original.text, handle) ?? original.text);
  const response = deliveryOptions(text);
  const action = completeReminderTime(originalRequest.body, response.body, m.at, zone, group);
  if (action)
    return {
      action,
      originalId: original.id,
      calendar: originalRequest.calendar || response.calendar,
      email: originalRequest.email || response.email,
    };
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
  const allMail = /\b(?:email reminders|reminder emails)[.!?]*$/i.test(latest.text.trim());
  const emailOnly = allMail || /\bemail reminder\b/i.test(latest.text);
  const mine = (
    await matchingReminders(c, thread, allMail ? { ...latest, replyTo: undefined } : latest)
  ).filter(({ pending }) => !emailOnly || !!pending.email);
  if (!mine.length) return { text: 'I can’t find a pending chat reminder from you here.', cancelled: false };
  if (!allMail && mine.length > 1)
    return { text: 'Which one? Swipe to reply to my confirmation with “cancel reminder”.', cancelled: false };
  await c.query(
    `UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1
     AND ((plan_id=ANY($2::text[]) AND kind='chat_reminder') OR (kind='reply' AND plan_id=ANY($3::text[])))
     AND status IN ('pending','sending')`,
    [
      thread.id,
      mine.map(({ id }) => id),
      mine.flatMap(({ id, pending }) => [id, ...(pending.repeatedIds ?? [])]),
    ],
  );
  const note = mine.some(({ pending }) => pending.calendar)
    ? ' If you added it to Calendar, delete that copy too.'
    : '';
  if (allMail) return { text: 'Got it, cancelled your pending email reminders.' + note, cancelled: true };
  return { text: 'Got it, cancelled that reminder.' + note, cancelled: true };
}

// Reminders can outlive the short edit history. Revoke a dependent grant
// immediately if an earlier question or a separate email instruction changes.
export async function revokeReminderSource(c: PoolClient, chat: string, source: string) {
  const { rows } = await c.query<{ plan_id: string; reply_body: Buffer }>(
    `SELECT plan_id,reply_body FROM deliveries WHERE chat_id=$1 AND kind='chat_reminder'
     AND status IN ('pending','sending') AND reply_body IS NOT NULL FOR UPDATE`,
    [chat],
  );
  const revoked = rows.flatMap((r) => {
    const saved = open<ChatReminder>(chat, r.reply_body);
    return saved.originalId === source || saved.email?.request === source ? [r.plan_id] : [];
  });
  if (revoked.length)
    await c.query(
      `UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1
       AND plan_id=ANY($2::text[]) AND kind IN ('chat_reminder','reply') AND status IN ('pending','sending')`,
      [chat, revoked],
    );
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

const offerEmailSetup =
  'Save this for your calendar alert. I need a verified email too. Want the setup link?';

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
  if (action.kind === 'ask')
    return {
      text: action.text,
      ...(action.missingTime && !originalId && { reminderTimePrompt: true as const }),
    };
  const wantsEmail = request.email || action.kind === 'email' || action.kind === 'setup';
  const canEmail =
    !thread.is_group &&
    thread.direct_peer === latest.senderId &&
    isMetaChat(thread.id) &&
    reminderMailAvailable();
  if (wantsEmail && !canEmail)
    return { text: 'Email reminders aren’t available in this chat. I haven’t set one.' };
  const email = wantsEmail ? await reminderDestination(c, thread) : undefined;
  if (action.kind !== 'schedule') {
    if (thread.is_group) return { text: calendarDmOnly };
    const mine = (await matchingReminders(c, thread, latest)).filter(
      (r) => +r.dueAt > Date.parse(now) && (!request.offerId || request.offerId === r.pending.offerId),
    );
    if (!mine.length) {
      if (request.offerId) return { text: 'That reminder choice is no longer active. Nothing changed.' };
      return {
        text: wantsEmail
          ? 'Try “remind me by email tomorrow at 9am to stretch”.'
          : 'No upcoming reminder here. Try “remind me tmr at 8am to stretch, add to calendar”.',
      };
    }
    if (mine.length > 1)
      return {
        text:
          'Which one? Swipe to reply to my confirmation with “' +
          (wantsEmail ? 'email reminder' : 'add to calendar') +
          '”.',
      };
    const [{ id, pending, dueAt }] = mine;
    delete pending.offerId;
    if (action.kind === 'decline') {
      if (!pending.calendar && !pending.email) {
        await cancelChatReminder(c, thread, { ...latest, replyTo: id });
        return { text: 'No problem, I won’t set that reminder.' };
      }
      await saveAlias(c, thread, latest, id, pending);
      return { text: 'Got it, I’ll leave your existing reminder options as they are.' };
    }
    const reminderDueAt = dueAt.toISOString();
    const timeZone = pending.zone ?? zone;
    const { day, clock } = stamp(reminderDueAt, latest.at, timeZone);
    const response: Omit<BotReply, 'quoteId'> = { text: '', reminderDueAt };
    const calendar = action.kind === 'calendar' || request.calendar;
    const link = calendar ? calendarLink(thread, pending, latest.id, dueAt, now) : '';
    const offeredLink = pending.calendar?.request === latest.id;
    if (wantsEmail && !email) {
      if (offeredLink) {
        response.text = offerEmailSetup;
        response.reminderOffer = 'setup';
      } else Object.assign(response, await reminderEmailInvite(c, thread));
    } else if (action.kind === 'setup') {
      // A yes to sending a setup link isn't a new email authorization.
      response.text = 'Your email is verified now. Want an email reminder too?';
      response.reminderOffer = 'email';
    } else if (email) {
      pending.email = { request: latest.id, grant: email.grant, dueAt: reminderDueAt, zone: timeZone };
      response.emailReminderId = id;
      response.text = `Got it, I’ll email your reminder ${day} at ${clock} instead of sending a DM.`;
      if (offeredLink) response.text += ' Save this for a calendar alert too.';
    } else if (pending.calendarOnly && offeredLink) {
      response.text = 'Save this on your phone for the alert. I won’t DM you.';
      if (canEmail && !pending.email && !request.offerId) {
        response.text += ' Want an email reminder too?';
        response.reminderOffer = 'email';
      }
    }
    if (response.reminderOffer) pending.offerId = latest.id;
    if (link && !response.setupToken) response.text += (response.text ? '\n' : '') + link;
    await saveAlias(c, thread, latest, id, pending);
    return response;
  }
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
    ...(canEmail && { zone }),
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
  async function acknowledge(saved: ChatReminder, repeated: boolean): Promise<Omit<BotReply, 'quoteId'>> {
    delete saved.offerId;
    const link = request.calendar ? calendarLink(thread, saved, latest.id, new Date(dueAt), now) : '';
    if (wantsEmail && !email) {
      // Keep a draft for the post-setup reply, never a fallback DM.
      if (!repeated) saved.calendarOnly = true;
      if (saved.calendar?.request === latest.id) {
        saved.offerId = latest.id;
        return { text: offerEmailSetup + '\n' + link, reminderOffer: 'setup', reminderDueAt: dueAt };
      }
      return { ...(await reminderEmailInvite(c, thread)), reminderDueAt: dueAt };
    }
    if (email) saved.email = { request: latest.id, grant: email.grant, dueAt, zone };
    const reply = (text: string) => ({ text, reminderDueAt: dueAt });
    if (saved.email && !email && saved.email.grant !== (await reminderDestination(c, thread))?.grant)
      return reply('Your previous email reminder is off. Reply “email reminder” to set it up again.');
    if (saved.email) {
      const intro = repeated && !email ? 'Already set, ' : 'Got it, ';
      return {
        ...reply(intro + when + ' I’ll email you a reminder' + detail + '.' + (link ? '\n' + link : '')),
        emailReminderId: saved.quoteId,
      };
    }
    if (calendarOnly) {
      saved.calendarOnly = true;
      const why = 'I can’t DM you ' + when + '. That’s outside Instagram’s 24h window. ';
      if (!link) {
        saved.offerId = latest.id;
        return {
          ...reply(
            why +
              (canEmail
                ? 'Want a calendar alert and an email reminder' + detail + '?'
                : 'Want an “add to calendar” link for a phone alert?'),
          ),
          reminderOffer: canEmail ? 'both' : 'calendar',
        };
      }
      const linked = saved.calendar?.request === latest.id;
      if (canEmail) saved.offerId = latest.id;
      return {
        ...reply(
          why +
            (linked ? 'Save this on your phone for the alert.' : '') +
            (canEmail ? ' Want an email reminder too?' : '') +
            '\n' +
            link,
        ),
        ...(canEmail && { reminderOffer: 'email' as const }),
      };
    }
    const prefix = repeated && !saved.calendarOnly ? 'Already set, ' : 'Got it, ';
    delete saved.calendarOnly;
    return reply(prefix + details + (link ? '\n' + link : ''));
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
    const response = await acknowledge(saved, true);
    await saveAlias(c, thread, latest, row.plan_id, saved);
    return response;
  }
  const response = await acknowledge(message, false);
  await c.query(
    `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body)
    VALUES ($1,$2,1,'chat_reminder',$3,$4) ON CONFLICT DO NOTHING`,
    [thread.id, latest.id, dueAt, seal(thread.id, message)],
  );
  return response;
}
