import { changeCue, hasActivity, isDateCue, normalized, proposal, timingFragment } from './proposal';
import { readPlace } from './place';
import { botReminders, confirmationText, followUpText, reminderTime } from './time';
import type { Evaluation, Message, Outcome, Plan } from './types';

const locationQuestion =
  /^(?:so |ok |wait |and )?(?:where(?: exactly)?(?: (?:are we (?:meeting|going)|should we (?:go|meet)|do (?:we|you|u) (?:wanna |want to )?(?:go|meet)|at|tho|though|is (?:it|that)))?|what (?:place|location|restaurant|mall|spot)|which (?:one|place|location|restaurant|mall|spot))\s*[?!.]*$/;
export const asksWhere = (m: Message) => locationQuestion.test(normalized(m.text));

export function quotesPlan(plan: Plan, id: string) {
  return (
    plan.promptId === id || plan.receiptId === id || plan.followUpId === id || plan.evidence.includes(id)
  );
}

function whereForPlan(plan: Plan, question?: Message) {
  return (
    question &&
    asksWhere(question) &&
    plan.participants.includes(question.senderId) &&
    (!question.replyTo || quotesPlan(plan, question.replyTo))
  );
}

const okay =
  /^(?:(?:yeah|yep|yes|sure),? )?ok+(?:ay+)?(?:,? (?:sounds good|that works|let'?s do it|perfect|great|go ahead|works for me|thanks))?[.!]*(?: ?👍\uFE0F?\p{Emoji_Modifier}?)?$/u;
const ack = (m: Message) =>
  /^(?:yes|yeah?|yep|yup|bet|sure|sounds (?:good|great)|(?:that )?works(?: for me)?|perfect|ok+(?:ay+)?|let'?s do it)[!.]*$/.test(
    normalized(m.text),
  );
const samePlace = (a: string, b: string) => normalized(a) === normalized(b);

export function clearRound(plan: Plan, source: Message) {
  plan.revision++;
  plan.yes = [];
  plan.reminderAt = null;
  if (plan.bot) plan.secondReminderAt = null;
  plan.evidence = [...plan.evidence.slice(-19), source.id];
  delete plan.receiptId;
  delete plan.promptId;
  delete plan.promptAt;
  delete plan.reactionAt;
  delete plan.reactionYes;
  delete plan.followUp;
  delete plan.followUpAt;
  delete plan.followUpId;
  delete plan.needs;
  plan.proposedAt = source.at;
  plan.proposalId = source.id;
}

function respond(
  input: Evaluation,
  result: Outcome,
  plan: Plan,
  source: Message,
  stage: NonNullable<Plan['followUp']>,
  needs?: Plan['needs'],
) {
  const statuses = {
    choice: 'deciding',
    details: 'rescheduling',
    approval: 'approving',
    cancelled: 'cancelled',
  } as const;
  clearRound(plan, source);
  plan.status = statuses[stage];
  if (needs) plan.needs = needs;
  plan.followUp = stage;
  result.prompts.push({ planId: plan.id, text: followUpText(plan, input.organizer) });
}

export function cancelPlan(input: Evaluation, result: Outcome, plan: Plan, source: Message, ask: boolean) {
  if (ask && plan.status === 'deciding') return;
  respond(input, result, plan, source, ask ? 'choice' : 'cancelled');
}

// An unquoted short answer must be part of this very exchange. Assistant
// messages are filtered from history, so check the proposal and its timestamp.
function adjacent(plan: Plan, input: Evaluation, allowWhere = false) {
  const latest = input.history.at(-1)!;
  const previous = input.history.slice(0, -1);
  const then = plan.proposedAt ?? plan.promptAt;
  if (!then) return false;
  const age = Date.parse(latest.at) - Date.parse(then);
  if (age < 0) return false;
  if (latest.replyTo) return latest.replyTo === plan.followUpId || latest.replyTo === plan.proposalId;
  if (age > 30 * 60_000) return false;
  const index = previous.findLastIndex((m) => m.id === plan.proposalId);
  const after = index < 0 ? previous.filter((m) => m.at >= then) : previous.slice(index + 1);
  return after.every(
    (m) => plan.participants.includes(m.senderId) && (ack(m) || (allowWhere && asksWhere(m))),
  );
}

function askForHearts(input: Evaluation, result: Outcome, plan: Plan, latest: Message) {
  if (Date.parse(plan.startsAt) <= Date.parse(input.now)) return;
  clearRound(plan, latest);
  plan.status = 'confirming';
  if (plan.bot) Object.assign(plan, botReminders(plan, input.now));
  else plan.reminderAt = reminderTime(plan.startsAt, plan.timeZone, input.now);
  result.prompts.push({ planId: plan.id, text: confirmationText(plan, input.organizer, input.promptStyle) });
}

const rescheduleRequest =
  /^(?:(?:(?:i|we) (?:actually |really )?)?(?:(?:have|need|want) to|gotta|wanna) |(?:can|could) we |let'?s |(?:just|js) (?=reschedule|postpone))?(?:reschedule|postpone|move|change|switch|push back)(?: (.+?))?\??$/;
const promptForChange =
  /^(?:how about|what about|can we (?:do|make it|meet)|could we (?:do|meet)|let'?s (?:do|meet|make it)|actually|make it|instead)\b|\binstead\s*\??$/;
const notAChange =
  /\b(?:cancel\w*|don'?t|not|never|maybe|might|should|if|or|could be|probably|i heard|he|she|they|my appointment|flight|train|shift|delivery|pick(?:up| up)|parking|reservation)\b/i;
function amendment(latest: Message, plan: Plan, context: boolean) {
  const raw = latest.text.trim();
  const text = normalized(raw);
  if (notAChange.test(text) || asksWhere(latest)) return;
  const venue = readPlace(raw, context ? 'answer' : 'change');
  const rest = venue ? venue.rest : text;
  const timeText = normalized(rest)
    .replace(/^(?:(?:nah|no|hey|sorry|actually|ok|wait|yo)\b[,! ]+)+/, '')
    .replace(
      /^(?:(?:i|we) (?:actually |really )?)?(?:(?:have|need|want) to|gotta|wanna) (?=reschedule|move|change|postpone|switch)/,
      '',
    )
    .replace(/\b(?:the |our )?(?:date|day|time|location|place|venue) to\b/g, 'it to');
  const dateOrTime = isDateCue(timeText) || /\d|\b(?:noon|midnight)\b/.test(timeText);
  const timingOnly = timingFragment(timeText);
  // A new invitation to a different activity is not a revision.
  const activity = hasActivity(timeText);
  if (activity && !timeText.includes(plan.title.toLowerCase())) return;
  // An edit that names the plan needs the same unrelated-topic checks as
  // "move it". Otherwise even "my mom moved her lunch" can change ours.
  const subject = activity
    ? timeText.replace(plan.title.toLowerCase(), 'it').replace(/\b(?:our|the|this) it\b/, 'it')
    : timeText;
  const explicit = changeCue.test(subject) || promptForChange.test(text) || rescheduleRequest.test(timeText);
  if (!venue && !explicit && !(context && timingOnly)) return;
  if (activity && !explicit && !context) return;
  // A standalone venue can also name the activity ("let's do lunch at
  // Earls"). No timing parser runs in this branch to reject unrelated words.
  if (
    !dateOrTime &&
    venue &&
    timeText &&
    (!activity ||
      !/^(?:(?:(?:can|could|shall) we|let'?s|how about|what about) )?(?:(?:do|have|grab|move|switch|change|meet (?:up )?for) )?it\??$/.test(
        subject,
      ))
  )
    return;
  let revised;
  if (dateOrTime) {
    // Normalise only a complete clock request. The date parser still has to
    // resolve its meridiem from the activity, e.g. lunch at 4 vs coffee at 4.
    const time = subject
      .replace(/\b(?:push|move) it (?:up|back) to\b/, 'move it to')
      .replace(
        /^(?:(?:(?:can|could) we |let'?s )?(?:(?:change|switch|reschedule|move) (?:it )?to |do |make it ))?(\d{1,2})(?: instead)?\??$/,
        'at $1',
      );
    revised = proposal({ ...latest, text: time }, plan.timeZone, plan);
    if (!revised || revised.title.toLowerCase() !== plan.title.toLowerCase()) return;
  }
  if (!revised && !venue) return;
  return { startsAt: revised?.startsAt, location: venue?.location };
}

// A venue question on a plan without a place is still a suggestion. Use the
// existing short chat history to recognize the other person's answer without
// changing the plan, the votes or the reminder while they're deciding.
const suggestsPlace = (m: Message) =>
  /\?$|^(?:how about|what about|what if|can we|could we|shall we|wanna|want to)\b/.test(normalized(m.text));

function agreedPlace(input: Evaluation, plan: Plan, latest: Message) {
  if (!ack(latest)) return;
  const prior = input.history.at(-2);
  if (!prior || !suggestsPlace(prior) || (latest.replyTo && latest.replyTo !== prior.id)) return;
  const age = Date.parse(latest.at) - Date.parse(prior.at);
  if (
    age < 0 ||
    age > 30 * 60_000 ||
    prior.senderId === latest.senderId ||
    !plan.participants.includes(prior.senderId) ||
    plan.evidence.includes(prior.id)
  )
    return;
  const before = input.history.at(-3);
  const where = whereForPlan(plan, before);
  // A new "yes" does not detach a venue suggestion from its quoted thread.
  if (prior.replyTo && !quotesPlan(plan, prior.replyTo) && !(where && prior.replyTo === before?.id)) return;
  const offer = readPlace(prior.text, where ? 'answer' : 'change');
  if (!offer || offer.rest) return;
  plan.evidence.push(prior.id);
  return { location: offer.location, startsAt: undefined };
}

// Personal assistants wait for the owner's OK. In a dedicated bot group,
// participants approve the change themselves with a new round of hearts.
export function handleChange(
  input: Evaluation,
  result: Outcome,
  plan: Plan,
  latest: Message,
  request: string,
  matches: (subject: string, plan: Plan) => boolean,
) {
  if (input.backfill || plan.status === 'suggested') return false;
  const pending = plan.status === 'rescheduling' || plan.status === 'deciding' || plan.status === 'approving';
  if (plan.status === 'approving' && okay.test(normalized(latest.text))) {
    if (
      latest.senderId === 'owner' &&
      adjacent(plan, input) &&
      (!plan.followUpAt || Date.parse(latest.at) >= Date.parse(plan.followUpAt))
    ) {
      askForHearts(input, result, plan, latest);
    }
    return true;
  }
  const move = rescheduleRequest.exec(request);
  if (
    move &&
    (!move[1] ||
      matches(move[1], plan) ||
      /^(?:the )?(?:date|time|day|location|place|spot|venue)$/.test(move[1]))
  ) {
    const whereOnly = /^(?:the )?(?:location|place|spot|venue)$/.test(move[1] ?? '');
    const needs = whereOnly ? 'where' : 'when';
    if (plan.status === 'rescheduling' && plan.needs === needs) return true;
    if (whereOnly) delete plan.location;
    respond(input, result, plan, latest, 'details', needs);
    return true;
  }
  const previous = input.history.at(-2);
  const question =
    previous && whereForPlan(plan, previous) && Date.parse(latest.at) - Date.parse(previous.at) < 180_000;
  const context = (pending && adjacent(plan, input, true)) || !!question || !!latest.replyTo;
  const edit =
    (!pending && !plan.location && agreedPlace(input, plan, latest)) || amendment(latest, plan, context);
  if (!edit) return false;
  const differentTime = !!edit.startsAt && Date.parse(edit.startsAt) !== Date.parse(plan.startsAt);
  const differentPlace = !!edit.location && (!plan.location || !samePlace(edit.location, plan.location));
  if (!differentTime && !differentPlace) return true;
  const firstPlace = !pending && !plan.location && differentPlace && !differentTime;
  if (firstPlace && suggestsPlace(latest)) return true;
  if (edit.location) plan.location = edit.location;
  if (edit.startsAt) plan.startsAt = edit.startsAt;
  if (firstPlace) {
    askForHearts(input, result, plan, latest);
    return true;
  }
  if (plan.needs === 'when' && !edit.startsAt) {
    respond(input, result, plan, latest, 'details', 'when');
  } else if (plan.needs === 'where' && !edit.location) {
    respond(input, result, plan, latest, 'details', 'where');
  } else if (plan.bot) {
    askForHearts(input, result, plan, latest);
  } else {
    respond(input, result, plan, latest, 'approval');
  }
  return true;
}
