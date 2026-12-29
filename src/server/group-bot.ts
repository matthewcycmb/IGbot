import type { Appointment } from './appointment-plan';
import type { TaskReason } from './task-reports';
import { routeOrigin } from './hugo-routes';
import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import type { PoolClient } from 'pg';
import { botReminders, type Message, type Plan } from '../planner';
import { isDateCue } from '../planner/proposal';
import { localZone } from '../zone';
import { seal } from './config';
import { isMetaChat } from './meta-config';
import { chatPolicyAnswer, availableBotAI, type BotAI, type BotDecision, type BotInput } from './bot-ai';
import type { Thread } from './db';
import { pinRequest, type PinAction } from './bot-pins';
import { continuesMeal } from './dining-request';
import { continuesLocation } from './hugo-links';
import { locationContext } from './bot-location';
import { chatTasks } from './chat-tasks';
import { admitBrowser, computerReply } from './computer-use';
import { previewBranch } from './waitlist-preview';
import { actionInstruction } from './computer-request';
import { requestAction } from './bot-actions';
import { addressedText } from './bot-address';
import { bigWayRequest, branchFollowUp } from './big-way';
import { scheduleNudge } from './group-nudges';
export { addressedText } from './bot-address';

const greetingReply = 'Yeah? What’s up?';

// Only a standalone opening or a clear thank-you can skip the model.
// A short reply like "hi" can be the word Hugo just asked to translate.
function privateSmallTalk(history: Message[], text: string) {
  const latest = history.at(-1)!;
  if (latest.replyTo || latest.voiceKey || latest.privateForm || text.length > 48) return;
  const prior = history.at(-2);
  const fresh = !prior || Date.parse(latest.at) - Date.parse(prior.at) >= 15 * 60_000;
  if (fresh) {
    if (/^(?:hi+|hey+|hello+|yo+)(?: there)?[?!. ]*(?:👋\p{Emoji_Modifier}?)?$/iu.test(text))
      return 'Hey! What’s up?';
    if (/^(?:what['’]?s up|sup|wsp)[?!. ]*$/i.test(text)) return 'Not much. What’s up with you?';
  } else if (
    prior.senderId === 'owner' &&
    !prior.reminderTimePrompt &&
    !/[?？؟]/u.test(prior.text) &&
    /^(?:thank(?:s+| you)(?: so much)?|ty|tysm|thx)[!. ]*$/i.test(text)
  ) {
    return 'Anytime!';
  }
}

// Allow one conversational question after a bare call. Do not treat it as
// a swipe, a tool command, or permission to answer general group chatter.
export function followsGreeting(history: Message[], handle: string, now: string) {
  const [call, greeting, question] = history.slice(-3);
  if (!question || question.replyTo || question.senderId === 'owner' || question.text.includes('@'))
    return false;
  const age = Date.parse(now) - Date.parse(greeting.at);
  return (
    greeting.senderId === 'owner' &&
    greeting.text === greetingReply &&
    greeting.replyTo === call.id &&
    call.senderId === question.senderId &&
    age >= 0 &&
    age < 120000 &&
    addressedText(call.text, handle) === '' &&
    /^(?:who|what(?:['’]?s)?|where|when|why|how|which|is|are|do|does|did|can|could|would|should|will|any)\b|\?\s*$/i.test(
      question.text.trim(),
    )
  );
}

export type BotReply = {
  support?: true;
  issue?: TaskReason;
  setupToken?: string;
  plainSetupLink?: boolean;
  payUrl?: string;
  receiptPreview?: true;
  text: string;
  quoteId: string;
  sourceAt?: string;
  // Only a validated public URL, never an invitation or session credential.
  browserPage?: string;
  reminderTimePrompt?: true;
  reminderOffer?: Message['reminderOffer'];
  reminderDueAt?: string;
  emailReminderId?: string;
  pin?: PinAction;
  appointment?: Appointment;
  form?: { id: string; submit: boolean; sender: string; approvalTurns?: number; snappy?: true };
  omitQuote?: true;
  awaitingSite?: true;
  previewUrl?: string;
};

export async function queueReply(
  c: PoolClient,
  thread: Thread,
  latest: Message,
  payload: Omit<BotReply, 'quoteId'>,
) {
  const reply: BotReply = { ...payload, quoteId: latest.id, sourceAt: latest.at };
  await c.query(
    `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body)
     VALUES ($1,$2,1,'reply',clock_timestamp(),$3) ON CONFLICT DO NOTHING`,
    [thread.id, latest.id, seal(thread.id, reply)],
  );
}

// Route explicit tool requests before the date parser. A flight or table
// request containing a date should never create a meetup.
export async function handleTool(
  c: PoolClient,
  thread: Thread,
  history: Message[],
  handle: string,
  now: string,
  actorKey?: string,
) {
  const latest = history.at(-1)!;
  if (latest.senderId === 'owner') return false;
  const stripped = addressedText(latest.text, handle);
  if (stripped === latest.text) return false; // Reported speech, not a command.
  if (stripped === '') {
    await queueReply(c, thread, latest, { text: greetingReply });
    return true;
  }
  // A direct check-in should still work during a model outage. An active
  // booking gets first chance to repeat its outstanding question in formTurn.
  if (!thread.is_group) {
    const message = (stripped ?? latest.text).trim();
    const checkIn =
      /^(?:(?:hey|hi|yo|hello)[,!. ]+)?(?:(?:are|r) )?(?:you|u) (?:still )?(?:there|here|around|online)[?!. ]*$/i;
    const answer = checkIn.test(message) ? 'I’m here. What’s up?' : privateSmallTalk(history, message);
    if (answer) {
      await queueReply(c, thread, latest, { text: answer });
      return true;
    }
  }
  const text = actionInstruction(stripped ?? latest.text);
  if (!thread.is_group || stripped !== undefined || latest.replyTo || /^\/(?:un)?pin\b/i.test(text.trim())) {
    const pin = pinRequest(text, latest, history);
    if (pin) {
      await queueReply(
        c,
        thread,
        latest,
        thread.is_group ? pin : { text: 'i can only pin messages in group chats' },
      );
      return true;
    }
  }
  const quoted = latest.replyTo
    ? history.find((m) => m.id === latest.replyTo && m.senderId === 'owner')
    : !thread.is_group && history.at(-2)?.senderId === 'owner'
      ? history.at(-2)
      : undefined;
  const selectedBranch = branchFollowUp(history, now);
  if (thread.is_group && stripped === undefined && !quoted && !selectedBranch) return false;
  const answer =
    selectedBranch ??
    (await computerReply(c, thread, latest, text, actorKey)) ??
    bigWayRequest(text, quoted?.text) ??
    (await chatTasks(c, thread, latest, text)) ??
    chatPolicyAnswer(text, !thread.is_group, isMetaChat(thread.id)) ??
    (await requestAction(
      c,
      thread,
      latest,
      text,
      quoted,
      now,
      undefined,
      locationContext(history, now)?.area,
      actorKey,
    ));
  if (!answer) return false;
  const url = actorKey && previewBranch(text, answer, thread.is_group);
  const previewUrl = url && actorKey && (await admitBrowser(thread, actorKey)) ? url : undefined;
  await queueReply(c, thread, latest, { text: answer, previewUrl });
  return true;
}

// An AI suggestion can only request reactions in this group. No inference ever
// constitutes consent. The participant IDs always come from the provider.
function suggestion(
  d: Extract<BotDecision, { kind: 'plan' }>,
  history: Message[],
  addressed: boolean,
  now: string,
  timeZone: string,
  group: boolean,
): Plan | undefined {
  const latest = history.at(-1)!;
  const source = history[d.proposer];
  if (!source || source.senderId === 'owner' || latest.senderId === 'owner') return;
  if (addressed ? source.id !== latest.id : source.senderId === latest.senderId) return;
  if (!addressed && latest.replyTo && latest.replyTo !== source.id) return;
  if (!d.title.trim() || /[\r\n@]/.test(d.title + (d.location ?? ''))) return;
  const start = Temporal.PlainDateTime.from(d.localStart).toZonedDateTime(
    localZone(timeZone, d.localStart + 'Z'),
    { disambiguation: 'reject' },
  );
  if (start.epochMilliseconds <= Date.parse(now)) return;
  const plan: Plan = {
    id: randomUUID(),
    revision: 1,
    bot: true,
    group,
    title: d.title,
    location: d.location || undefined,
    startsAt: start.toInstant().toString({ smallestUnit: 'millisecond' }),
    timeZone,
    reminderAt: null,
    leadMinutes: d.leadMinutes ?? undefined,
    participants: addressed ? [latest.senderId] : [source.senderId, latest.senderId],
    openInvite: group && addressed,
    yes: [],
    evidence: addressed ? [latest.id] : [source.id, latest.id],
    status: 'confirming',
    proposalId: latest.id,
    proposedAt: latest.at,
  };
  return Object.assign(plan, botReminders(plan, now));
}

export async function assistGroup(
  c: PoolClient,
  thread: Thread,
  plans: Plan[],
  history: Message[],
  timeZone: string,
  now: string,
  handle: string,
  injected?: BotAI,
  turn?: { replyingToBot: boolean; admit: () => Promise<boolean>; defer?: boolean },
) {
  const latest = history.at(-1)!;
  if (!handle || latest.senderId === 'owner' || (!turn && !injected)) return;
  const mealFollowup = thread.is_group && continuesMeal(history, now);
  const addressed =
    !thread.is_group ||
    !!turn?.replyingToBot ||
    continuesLocation(history, now) ||
    addressedText(latest.text, handle) !== undefined;
  if (!addressed) {
    if (!turn || (await scheduleNudge(c, thread, latest, now, turn.admit))) return;
    // No need to send every message to AI. Only consider a second human
    // responding to recent planning language that the local rules missed.
    if (
      !/\b(?:yes+|ye+a+h*|sure|ok(?:ay)?|bet|down|in|works|great|count me|good|perfect|there|free|let['’]?s|deal|awesome|love|join|make it|sounds|absolutely|definitely|game|keen)\b|👍/iu.test(
        latest.text,
      )
    )
      return;
    const earlier = history.slice(-6, -1).filter((m) => m.senderId !== 'owner');
    if (
      !earlier.some(
        (m) =>
          m.senderId !== latest.senderId &&
          isDateCue(m.text) &&
          !plans.some((p) => p.evidence.includes(m.id)),
      )
    )
      return;
    if (/^(?:\/|stop\b|cancel\b)/i.test(latest.text)) return;
    history = [...earlier, latest];
  }
  // Explicit requests have already reserved this turn. Passive agreements
  // only consume a turn once the local participation checks match.
  if (turn && !(await turn.admit())) return;
  const input: BotInput = {
    history,
    timeZone,
    now,
    addressed,
    handle,
    direct: !thread.is_group,
    ...(!thread.is_group && isMetaChat(thread.id) && { metaDirect: true }),
  };
  if (turn?.defer) return { input, mealFollowup };
  let issue: TaskReason | undefined;
  const text = await draftAssistant(input, plans, injected, mealFollowup, (reason) => {
    issue = reason;
  });
  if (text !== undefined) await queueReply(c, thread, latest, { text, issue });
}

// This step needs no SQL client. A typed conversation can release every
// connection while the conversation model and any restaurant search run.
export async function draftAssistant(
  input: BotInput,
  plans: Plan[],
  injected?: BotAI,
  mealFollowup = false,
  onFailure?: (reason: TaskReason) => void,
) {
  const { history, timeZone, now, addressed, direct, metaDirect } = input;
  let searching = false;
  try {
    const ai = availableBotAI(injected);
    if (!ai) {
      if (addressed) onFailure?.('ai');
      if (addressed) return 'chat’s down for a bit. i can still help with simple reminders';
      return;
    }
    const decision = await ai.decide(input);
    if (direct && (!decision || decision.kind === 'ignore')) return 'what can i help with?';
    if (mealFollowup && decision.kind !== 'restaurant') return;
    if (decision.kind === 'plan') {
      // Reaction-backed reminders require a fresh list of reactions at send time.
      // Meta DMs use the explicit one-time scheduler earlier in processMessage.
      if (metaDirect) return 'What time should I send the reminder? Try “remind me at 6pm about dinner”.';
      const plan = suggestion(decision, history, addressed, now, timeZone, !direct);
      if (!plan) {
        if (addressed) return 'what day and time are we thinking?';
        return;
      }
      const duplicate = plans.some(
        (p) =>
          p.evidence.some((id) => plan.evidence.includes(id)) ||
          (p.startsAt === plan.startsAt && !['cancelled', 'declined'].includes(p.status)),
      );
      if (!duplicate) plans.push(plan);
      else if (addressed) return 'already got a plan then. reply to the original if you wanna change it';
    } else if (addressed && decision.kind === 'answer') {
      return decision.text?.trim() || (direct ? 'what can i help with?' : undefined);
    } else if (addressed && decision.kind === 'restaurant') {
      if (!decision.area.trim()) return 'what city or neighbourhood?';
      searching = true;
      const result = await ai.restaurants(
        decision.area,
        decision.query,
        decision.limit,
        decision.order,
        routeOrigin(history, now),
      );
      return result?.trim() || (direct ? 'what city or neighbourhood?' : undefined);
    } else if (addressed && !direct) {
      return 'what do you need?';
    }
  } catch (error) {
    let reason: TaskReason = searching ? 'dining' : 'ai';
    if (error && typeof error === 'object' && 'status' in error && error.status === 429) {
      const quota =
        ('code' in error && error.code === 'api_key_spend_limit_exceeded') ||
        ('type' in error && error.type === 'insufficient_quota');
      // No model input, account details or untrusted provider text in logs.
      console.warn(quota ? 'Hugo model spending limit reached' : 'Hugo model temporarily rate limited');
      reason = quota ? 'model_budget' : 'model_limit';
      if (direct) {
        onFailure?.(reason);
        return 'I’m here. I can’t answer that right now, but I can still set reminders.';
      }
    }
    if (addressed) onFailure?.(reason);
    if (addressed)
      return searching
        ? 'couldn’t verify any spots there. wanna try a different neighbourhood?'
        : 'couldn’t get that one. mind trying again in a bit?';
  }
}
