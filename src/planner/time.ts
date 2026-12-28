import { localZone } from '../zone';
import { displayFragment } from '../perspective';
import { Temporal } from '@js-temporal/polyfill';
import type { Plan } from './types';
import { formatPrompt, signoff } from './messages';

// A calendar day in the plan's time zone can be 23 or 25 hours long.
export function reminderTime(startsAt: string, timeZone: string, now: string): string | null {
  const start = Temporal.Instant.from(startsAt);
  const current = Temporal.Instant.from(now);
  if (Temporal.Instant.compare(start, current.add({ hours: 24 })) < 0) return null;
  const reminder = start.toZonedDateTimeISO(localZone(timeZone, startsAt)).subtract({ days: 1 }).toInstant();
  return Temporal.Instant.compare(reminder, current) > 0
    ? reminder.toString({ smallestUnit: 'millisecond' })
    : null;
}

// Group reminders use elapsed time, including across daylight saving changes.
// Recompute on confirmation so a late vote cannot trigger an overdue reminder.
export function botReminders(
  plan: Plan,
  now: string,
): { reminderAt: string | null; secondReminderAt: string | null } {
  const start = Date.parse(plan.startsAt);
  const current = Date.parse(now);
  const leads = plan.leadMinutes === undefined ? [1440, 120] : [plan.leadMinutes];
  const pending = leads
    .filter((minutes) => Number.isSafeInteger(minutes) && minutes > 0)
    .map((minutes) => start - minutes * 60_000)
    .filter((at) => at > current)
    .map((at) => new Date(at).toISOString());
  return { reminderAt: pending[0] ?? null, secondReminderAt: pending[1] ?? null };
}

function leadTime(plan: Plan, at: string) {
  const minutes = (Date.parse(plan.startsAt) - Date.parse(at)) / 60_000;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes} min`;
}

function botSchedule(plan: Plan) {
  const leads = [plan.reminderAt, plan.secondReminderAt].flatMap((at) => (at ? [leadTime(plan, at)] : []));
  return leads.length ? `i’ll ping you ${leads.join(' and ')} before` : 'too close for a reminder this time';
}

function localTime(plan: Plan) {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: localZone(plan.timeZone, plan.startsAt),
  })
    .format(new Date(plan.startsAt))
    .replace(':00', '')
    .replace(/\s/g, '')
    .toLowerCase();
}

function details(plan: Plan) {
  const day = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: localZone(plan.timeZone, plan.startsAt),
  }).format(new Date(plan.startsAt));
  const title = plan.title.toLowerCase();
  // Keep exact place names such as My Thai. Only a reference to the
  // speaker's own place needs rewording, and only in Hugo's voice.
  const relativePlace =
    plan.location &&
    /^(?:my|our) (?:place|house|home|office|apartment|school|work|dorm)$/i.test(plan.location);
  return {
    title: plan.bot ? displayFragment(title, plan.group === false) : title,
    day: day.toLowerCase(),
    time: localTime(plan),
    location:
      plan.bot && relativePlace ? displayFragment(plan.location!, plan.group === false) : plan.location,
  };
}

function botSummary(plan: Plan) {
  const { title, day, time, location } = details(plan);
  return `${title} on ${day} at ${time}${location ? ' · ' + location : ''}`;
}

export function appointmentVote(plan: Plan) {
  const who = plan.participants.length === 1 ? 'you + one friend' : 'you two';
  return `❤️ to confirm (${who})\n${botSchedule(plan)}`;
}

export function confirmationText(plan: Plan, organizer: string, style = 1) {
  if (plan.bot) {
    if (plan.appointment) return `so just to confirm:\n\n${botSummary(plan)}?\n\n${appointmentVote(plan)}`;
    if (plan.group === false && !plan.openInvite && plan.participants.length === 1)
      return `${botSummary(plan)}?\nreact ❤️ here to confirm. ${botSchedule(plan)}`;
    const vote =
      plan.openInvite && plan.participants.length === 1
        ? 'react ❤️ here to lock it in (you + one friend)'
        : 'you two, react ❤️ here to lock it in';
    return `${botSummary(plan)}?\n${vote}. ${botSchedule(plan)}`;
  }
  return formatPrompt(details(plan), organizer, style);
}

export function reminderText(plan: Plan, organizer: string, second = false) {
  if (plan.bot) {
    if (plan.appointment) return `still good for ${botSummary(plan)}?\n\n❤️ to confirm again`;
    const at = second ? plan.secondReminderAt : plan.reminderAt;
    const { title, day, time, location } = details(plan);
    return `${title}${at ? ' in ' + leadTime(plan, at) : ''} 👋\n${day} at ${time}${location ? ' · ' + location : ''}`;
  }
  return `still good for ${plan.title.toLowerCase()} tomorrow at ${localTime(plan)}${plan.location ? '\nat ' + plan.location : ''}?\n\n❤️ to confirm\n${signoff(organizer)}`;
}

export function followUpText(plan: Plan, organizer: string) {
  const { title, day, time } = details(plan);
  if (plan.bot) {
    if (plan.followUp === 'choice') return `move ${title} or call it off?`;
    if (plan.followUp === 'details')
      return plan.needs === 'where'
        ? `where are you meeting for ${title}?`
        : `what day and time for ${title} instead?`;
    if (plan.followUp === 'cancelled') return `got it, no more reminders for ${title}`;
  }
  const name = organizer.trim().split(/\s+/)[0]?.toLowerCase() || 'organizer';
  let body: string;
  switch (plan.followUp) {
    case 'choice':
      body = 'oh ok, are we gonna reschedule or just cancel?';
      break;
    case 'details':
      body =
        plan.needs === 'where'
          ? 'where should we meet for ' + title + '?'
          : `no worries, what day and time work for ${title} instead?`;
      break;
    case 'approval':
      body = `${name}, does this change work for you?\n\n${title} on ${day} at ${time}${plan.location ? '\nat ' + plan.location : ''}\n\nreply “ok” and i’ll ask everyone to confirm.`;
      break;
    case 'cancelled':
      body = `got it, ${title} is cancelled. no more reminders for this one.`;
      break;
    default:
      throw Error('Missing conversation step');
  }
  return plan.bot ? body : body + '\n' + signoff(organizer);
}

export function receiptText(plan: Plan, organizer: string) {
  if (plan.bot && plan.appointment && plan.status === 'reconfirmed') return `all set! ${botSummary(plan)}`;
  if (plan.bot && plan.appointment)
    return `locked in! ${botSummary(plan)}\n${botSchedule(plan)} · /cancel to stop reminders`;
  if (plan.bot) return `locked in! ${botSummary(plan)}\n${botSchedule(plan)} · /cancel to call it off`;
  const { title, day, time } = details(plan);
  const status = plan.status === 'reconfirmed' ? 'all set' : 'locked in';
  return `${status}! ${title} on ${day} at ${time}${plan.location ? '\nat ' + plan.location : ''}.\n/cancel to call it off\n${signoff(organizer)}`;
}
