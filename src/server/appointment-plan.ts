import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { botReminders, type Plan } from '../planner';
import { localZone } from '../zone';

// Only public booking details travel with the receipt. No form payload,
// contact data, provider prose, or private confirmation code.
export type Appointment = {
  title: string;
  location?: string;
  startsAt: string;
  timeZone: string;
  requester: string;
  partner?: string;
  sources: string[];
};

export function appointmentInstant(date: string, time: string, zone: string) {
  try {
    return Temporal.PlainDateTime.from(date + 'T' + time)
      .toZonedDateTime(localZone(zone, date + 'T12:00Z'), { disambiguation: 'reject' })
      .toInstant()
      .toString({ smallestUnit: 'millisecond' });
  } catch {
    return;
  }
}

export function appointmentPlan(plans: Plan[], a: Appointment, now: string): Plan | undefined {
  const at = Date.parse(a.startsAt);
  if (!(at > Date.parse(now)) || !a.sources.length || !a.requester || a.requester === 'owner') return;
  // A group may already have agreed to meet before someone booked it.
  // Upgrade that meetup in place so its old reminder rows are retired.
  const prior = plans.find(
    (p) =>
      Date.parse(p.startsAt) === at &&
      !['cancelled', 'declined', 'suggested'].includes(p.status) &&
      (!p.location || !a.location || p.location.toLowerCase() === a.location.toLowerCase()),
  );
  if (
    plans.some((p) =>
      p.evidence.some((id) => a.sources.includes(id) && (p !== prior || id === a.sources.at(-1))),
    )
  )
    return;
  if (
    prior &&
    (prior.appointment ||
      !prior.bot ||
      !prior.group ||
      !prior.participants.includes(a.requester) ||
      !['confirming', 'confirmed'].includes(prior.status))
  )
    return;
  const plan: Plan = {
    id: prior?.id ?? randomUUID(),
    revision: (prior?.revision ?? 0) + 1,
    title: a.title,
    location: a.location ?? prior?.location,
    startsAt: a.startsAt,
    timeZone: a.timeZone,
    reminderAt: null,
    appointment: true,
    ...(prior?.pinnedPromptId && { pinnedPromptId: prior.pinnedPromptId }),
    bot: true,
    group: true,
    openInvite: prior ? prior.openInvite : !a.partner,
    leadMinutes: 1440,
    status: 'confirming',
    participants: prior ? [...prior.participants] : a.partner ? [a.requester, a.partner] : [a.requester],
    yes: [],
    evidence: [...a.sources],
    proposalId: a.sources.at(-1),
    proposedAt: now,
  };
  return Object.assign(plan, botReminders(plan, now));
}

export function withAppointment(plans: Plan[], plan: Plan) {
  return [...plans.filter((p) => p.id !== plan.id), plan];
}
