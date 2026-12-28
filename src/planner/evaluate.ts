import { localZone } from '../zone';
import { randomUUID } from 'node:crypto';
import { configuredClassifier, minimize, possibleAgreement, type Classifier } from './ai';
import { isDateCue, hasActivity, normalized, proposal, timingFragment } from './proposal';
import { readPlace } from './place';
import { asksWhere, cancelPlan, clearRound, handleChange, quotesPlan } from './changes';
import { botReminders, confirmationText, reminderTime } from './time';
import type { Evaluation, Message, Outcome, Plan } from './types';

const stop =
  /^(?:(?:stop|pause|mute|disable)(?: (?:the |this )?(?:bot|planner|assistant|reminders?|planning))?|opt out|unsubscribe|do not track)(?: please)?[.!]*$/;
export const isStopCommand = (text: string) => stop.test(normalized(text));
const affirmative =
  /^(?:(?:yeah|yes|yep|yup|ok|okay|sure|bet) )?(?:y+e+s+|yeah+|yep+|yup+|y|ok+(?:ay+)?|sure(?: thing)?|absolutely|bet|for sure|sounds (?:good+|great|perfect|like a plan)(?: to me)?|(?:that |that time )?works(?: for me)?|let'?s (?:go|do it)|(?:i'?m |i am )?(?:so |totally )?(?:in|down|coming|up for it)|i'?ll (?:be there|come|see (?:you|u) there)|i can (?:do that|make it|come)|count me in|see (?:you|u) (?:then|there)|perfect|definitely|confirmed|still (?:in|good)|deal)(?: (?:for sure|thanks|please))?$/;
const negativeReply = /^(?:no+|nope|nah|pass|not anymore|i can'?t)$/;
const clean = (text: string) =>
  normalized(text)
    .replace(/[.!,:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
// Strip only trailing celebrations. A reply still needs affirmative words,
// and question marks or mixed signals like "yes 🤷" stay intact.
const answerText = (text: string) =>
  clean(text)
    .replace(/(?:[🙌🎉🎊🥳🥂👏✨🔥👍😊😄🤝]\uFE0F?\p{Emoji_Modifier}? *)+$/u, '')
    .trim();
const isYes = (m: Message) => affirmative.test(answerText(m.text).replace(/^yea+\b/, 'yeah'));
const active = (plan: Plan, now: string) =>
  plan.status !== 'cancelled' && plan.status !== 'declined' && Date.parse(plan.startsAt) > Date.parse(now);

function targetPlan(plans: Plan[], message: Message, text: string) {
  const { replyTo } = message;
  if (replyTo) {
    const quoted = plans.filter((p) => quotesPlan(p, replyTo));
    return quoted.length === 1 ? quoted[0] : undefined;
  }
  // Match a title in a question without removing the question mark from
  // agreement or cancellation decisions.
  const words = ' ' + clean(text).replace(/'s\b/g, '').replace(/\?+/g, ' ') + ' ';
  const named = plans.filter((p) => words.includes(' ' + p.title.toLowerCase() + ' '));
  if (named.length === 1) return named[0];
  if (plans.length === 1 && (!hasActivity(text) || readPlace(message.text, 'change'))) return plans[0];
}

function matchesPlan(object: string, plan: Plan) {
  const subject = object.replace(/^(?:our|the|this) /, '');
  const title = plan.title.toLowerCase();
  if (subject === title || /^(?:it|this|that|plans?)$/.test(subject)) return true;
  if (!isDateCue(subject)) return false;
  const day = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    timeZone: localZone(plan.timeZone, plan.startsAt),
  })
    .format(new Date(plan.startsAt))
    .toLowerCase();
  return [day, day + ' ' + title, day + "'s " + title, title + ' on ' + day, title + ' ' + day].includes(
    subject,
  );
}

const requestText = (text: string) =>
  clean(text)
    .replace(/^(?:(?:hey|yo|nah|no|sorry|i'?m sorry|please|unfortunately|actually|wait|oh|ok) )+/, '')
    .replace(/^(i|we) (?:actually |really |just )+/, '$1 ')
    .replace(/ (?:please|sorry|tho|though)$/, '');

// Match the complete request and its object. "Cancel lunch delivery" and
// "I cancelled my flight" must never modify the only plan in the chat.
function withdrawal(text: string, plan: Plan) {
  const phrase = requestText(text.replace(/(?:[😔😢😭🙏]\uFE0F?\p{Emoji_Modifier}? *)+$/u, ''));
  if (negativeReply.test(phrase)) return 'reply';
  if (/^(?:i'?m out|count me out|i'?m not coming)$/.test(phrase)) return 'declined';
  // A firm command ends the plan immediately. A personal change of
  // circumstances opens a choice and suspends the old reminder.
  const request = /^(?:i|we) (?:(?:need|have|want) to|gotta|wanna) (?:just |js )?cancel(?: (.+))?$/.exec(
    phrase,
  );
  if (request && (!request[1] || matchesPlan(request[1], plan))) return 'choice';
  const command = /^(?:\/cancel|(?:let'?s )?(?:(?:just|js) )?cancel)(?: (.+))?$/.exec(phrase);
  if (command && (!command[1] || matchesPlan(command[1], plan))) return 'cancelled';
  const calledOff = /^(?:(?:let'?s )?call (.+) off|(.+?)(?: is| are|'s)? (?:off|cancell?ed))$/.exec(phrase);
  if (calledOff && matchesPlan(calledOff[1] ?? calledOff[2], plan)) return 'cancelled';
  const decline =
    /^(?:i )?(?:can'?t|cannot|can no longer|won'?t be able to) (?:make|come|go|do)(?: (.+))?$/.exec(
      phrase.replace(/ (?:anymore|any more)$/, ''),
    );
  if (decline && (!decline[1] || matchesPlan(decline[1].replace(/^(?:it )?(?:to|on) /, ''), plan)))
    return 'declined';
}

// A short "no" can decline a pending prompt until the topic changes.
// A direct reply to that prompt disambiguates it even in a busy group chat.
function answersPrompt(plan: Plan, history: Message[]) {
  const latest = history.at(-1)!;
  if (!plan.promptId || (plan.promptAt && Date.parse(latest.at) < Date.parse(plan.promptAt))) return false;
  if (latest.replyTo) return latest.replyTo === plan.promptId;
  return !history
    .slice(0, -1)
    .some(
      (m) =>
        !plan.evidence.includes(m.id) &&
        !isYes(m) &&
        (!plan.promptAt || Date.parse(m.at) >= Date.parse(plan.promptAt)),
    );
}

// A short reply can only bind to the last unanswered invitation or an explicit
// reply target. Never pair an unrelated "yes" with an older date in this chat.
function invitationContext(history: Message[]) {
  const latest = history.at(-1)!;
  const previous = history.slice(-8, -1);
  const index = latest.replyTo
    ? previous.findIndex((m) => m.id === latest.replyTo)
    : previous.findLastIndex((m) => !isYes(m));
  if (index < 0) return;
  const source = previous[index];
  const age = Date.parse(latest.at) - Date.parse(source.at);
  if (age < 0 || age > 24 * 3600_000) return;
  const accepted = previous.slice(index + 1);
  if (accepted.some((m) => !isYes(m) || (m.replyTo && m.replyTo !== source.id))) return;
  return { source, fragments: previous.slice(Math.max(0, index - 3), index), replies: [...accepted, latest] };
}

// Place names are parsed locally and stripped before interpreting dates
// or sending candidate fragments to the agreement classifier.
function readProposal(source: Message, fragments: Message[], timeZone: string, bot = false) {
  let location: string | undefined;
  const parts: string[] = [];
  const evidence: string[] = [];
  let activityCount = 0;
  for (const item of [source, ...fragments.toReversed()]) {
    const age = Date.parse(source.at) - Date.parse(item.at);
    if (age < 0 || age > 180_000) return;
    const venue =
      readPlace(item.text, 'invitation') ??
      (item === source && fragments.length ? readPlace(item.text, 'answer') : undefined);
    if (venue) {
      if (location && normalized(location) !== normalized(venue.location)) return;
      location = venue.location;
    }
    evidence.unshift(item.id);
    const text = venue ? venue.rest : item.text;
    if (!text || (location && asksWhere(item))) continue;
    if (hasActivity(text)) activityCount++;
    else if (!timingFragment(text)) return;
    if (activityCount > 1) return;
    parts.unshift(text);
    if (!activityCount) continue;
    const invitation =
      parts.length === 1 ? parts[0] : parts.map((t) => t.trim().replace(/[?!.]+$/, '')).join(' ') + '?';
    const candidate = proposal({ ...item, text: invitation }, timeZone, undefined, bot);
    if (candidate) return { ...candidate, invitation, evidence, location };
  }
}

// Keep “yes, at The Keg” distinct from “yes, if I can” or a venue
// counteroffer. The classifier sees the agreement words alone.
function answerWithLocation(message: Message) {
  if (message.text.includes('?')) return;
  const match = /^(.{1,38}?)[, ]+((?:at|in|inside|let['’]?s (?:do|meet at)) .+)$/i.exec(message.text.trim());
  if (!match || !isYes({ ...message, text: match[1] })) return;
  const place = readPlace(match[2], 'answer');
  return place && !place.rest ? { location: place.location, answer: match[1] } : undefined;
}

async function interpret(input: Evaluation, result: Outcome, classify?: Classifier | null) {
  const { history, now, timeZone, backfill, group, organizer, bot } = input;
  const latest = history.at(-1);
  if (
    !latest?.text.trim() ||
    latest.text.length > 500 ||
    result.plans.some((p) => p.evidence.includes(latest.id))
  )
    return;
  const text = normalized(latest.text);
  if (isStopCommand(text) && !backfill) {
    result.mute = true;
    return;
  }
  const open = result.plans.filter((p) => active(p, now));
  const previous = history.at(-2);
  // A quoted reply to a venue suggestion can refer to a bubble that has
  // deliberately not been saved as plan evidence yet.
  const answeringOffer = latest.replyTo && latest.replyTo === previous?.id && isYes(latest);
  const target =
    targetPlan(open, latest, text) ??
    (answeringOffer && open.length === 1 && !open[0].location && !open[0].followUp ? open[0] : undefined);
  if (target?.participants.includes(latest.senderId)) {
    const intent = withdrawal(text, target);
    if (intent === 'choice' || intent === 'cancelled') {
      if (backfill || target.status === 'suggested') {
        target.status = 'cancelled';
        target.reminderAt = null;
        if (target.bot) target.secondReminderAt = null;
      } else cancelPlan(input, result, target, latest, intent === 'choice');
      return;
    }
    if (intent === 'declined' || intent === 'reply') {
      const withdrawing =
        target.status === 'confirming' &&
        !target.promptId &&
        target.evidence.includes(latest.replyTo ?? history.at(-2)?.id ?? '');
      const pending = target.status === 'confirming' || target.status === 'checking';
      if (
        intent === 'reply' &&
        !withdrawing &&
        !((pending || latest.replyTo) && answersPrompt(target, history))
      )
        return;
      if (group && target.participants.length > 2 && latest.senderId !== 'owner') {
        target.participants = target.participants.filter((id) => id !== latest.senderId);
        target.yes = target.yes.filter((id) => id !== latest.senderId);
        if (target.reactionYes)
          target.reactionYes = target.reactionYes.filter((id) => id !== latest.senderId);
        if (target.reactionAt) delete target.reactionAt[latest.senderId];
        target.evidence.push(latest.id);
        if (
          target.yes.length === target.participants.length &&
          (target.status === 'checking' || target.status === 'confirming')
        ) {
          target.status = target.status === 'checking' ? 'reconfirmed' : 'confirmed';
        }
      } else {
        clearRound(target, latest);
        target.status = 'declined';
      }
      return;
    }
    // A new invitation may be split into "Dinner tomorrow at 7?" and
    // "at Earls". Keep the second bubble with that invitation.
    const separateInvite =
      previous &&
      !latest.replyTo &&
      !target.evidence.includes(previous.id) &&
      Date.parse(latest.at) - Date.parse(previous.at) <= 180_000 &&
      hasActivity(previous.text) &&
      readPlace(latest.text, 'change') &&
      readProposal(previous, history.slice(-5, -2), timeZone);
    if (!separateInvite && handleChange(input, result, target, latest, requestText(text), matchesPlan))
      return;
  }

  const withLocation = answerWithLocation(latest);
  const explicit = isYes(latest) || !!withLocation;
  if (!explicit && !(classify && possibleAgreement(text))) return;
  const context = invitationContext(history);
  const source = context?.source;
  const recognized =
    source && context && !result.plans.some((p) => p.evidence.includes(source.id))
      ? readProposal(source, context.fragments, timeZone, bot)
      : undefined;

  if (recognized && context && source) {
    if (Date.parse(recognized.startsAt) <= Date.parse(now)) return;
    const agreed = new Set([source.senderId, ...context.replies.map((m) => m.senderId)]);
    if (bot) {
      if (!group || agreed.size !== 2 || agreed.has('owner')) return;
    } else if (agreed.size < 2 || !agreed.has('owner') || (!group && agreed.size !== 2)) return;
    if (context.fragments.some((m) => recognized.evidence.includes(m.id) && !agreed.has(m.senderId))) return;
    if (result.plans.some((p) => recognized.evidence.some((id) => p.evidence.includes(id)))) return;
    const participants = [...agreed];
    if (
      recognized.location &&
      withLocation &&
      normalized(recognized.location) !== normalized(withLocation.location)
    )
      return;
    const location = recognized.location ?? withLocation?.location;
    // A full restatement of an ongoing edit cannot bypass the owner's OK.
    if (
      open.some(
        (p) => ['approving', 'deciding', 'rescheduling'].includes(p.status) && p.title === recognized.title,
      )
    )
      return;
    const sameTime = open.find((p) => p.startsAt === recognized.startsAt);
    if (sameTime && (backfill || sameTime.status !== 'suggested' || sameTime.title !== recognized.title))
      return;
    const prior = sameTime;
    if (classify) {
      try {
        const accepted = await classify({
          proposal: minimize(recognized.invitation, recognized.title),
          response: minimize(answerText(withLocation?.answer ?? latest.text), recognized.title),
        });
        if (!accepted) return;
      } catch {
        // Refusals, malformed output, timeouts and outages must not trigger sends.
        return;
      }
    }
    const plan: Plan = {
      id: prior?.id ?? randomUUID(),
      revision: (prior?.revision ?? 0) + 1,
      title: recognized.title,
      location,
      proposalId: latest.id,
      proposedAt: latest.at,
      startsAt: recognized.startsAt,
      timeZone,
      group,
      reminderAt: bot ? null : reminderTime(recognized.startsAt, timeZone, now),
      participants,
      yes: [],
      evidence: [...recognized.evidence, ...context.replies.map((m) => m.id)],
      status: backfill ? 'suggested' : 'confirming',
    };
    if (bot) {
      plan.bot = true;
      Object.assign(plan, botReminders(plan, now));
    }
    if (prior) result.plans[result.plans.indexOf(prior)] = plan;
    else result.plans.push(plan);
    if (!backfill)
      result.prompts.push({ planId: plan.id, text: confirmationText(plan, organizer, input.promptStyle) });
    return;
  }

  // Conversational agreement can add participants until the prompt goes out.
  // After that only reactions to the prompt can confirm the plan.
  if (
    explicit &&
    !backfill &&
    group &&
    !target?.bot &&
    target?.status === 'confirming' &&
    !target.promptId &&
    source &&
    target.evidence.includes(source.id) &&
    !target.participants.includes(latest.senderId)
  ) {
    target.participants.push(latest.senderId);
    target.evidence.push(latest.id);
  }
}

// Passing null forces local-only evaluation even when credentials are present.
export async function evaluate(
  input: Evaluation,
  classify: Classifier | null | undefined = configuredClassifier(),
): Promise<Outcome> {
  const result: Outcome = { plans: input.plans.map((plan) => structuredClone(plan)), prompts: [] };
  if (input.bot) {
    // The connected profile is the bot itself. Its own replies cannot be
    // interpreted as invitations, votes, opt-outs or changes of plan.
    if (!input.backfill && input.history.at(-1)?.senderId === 'owner') return result;
    input = { ...input, history: input.history.filter((message) => message.senderId !== 'owner') };
  }
  if (!input.backfill) {
    await interpret(input, result, classify);
  } else {
    // Historical messages may suggest plans privately, never cause writes to
    // Instagram or be counted as a new reply to a live confirmation prompt.
    const live = result.plans.filter((p) => p.status !== 'suggested');
    result.plans = result.plans.filter((p) => p.status === 'suggested');
    const history = input.history.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (let end = 1; end <= history.length; end++) {
      await interpret({ ...input, history: history.slice(Math.max(0, end - 8), end) }, result, classify);
    }
    result.plans = [
      ...live,
      ...result.plans.filter(
        (p) =>
          p.status === 'suggested' &&
          !live.some(
            (current) =>
              current.startsAt === p.startsAt || current.evidence.some((id) => p.evidence.includes(id)),
          ),
      ),
    ];
  }
  return result;
}
