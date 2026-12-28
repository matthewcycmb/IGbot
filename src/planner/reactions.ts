import { isConfirmReaction } from './messages';
import type { Plan, Message } from './types';

type Reaction = Pick<Message, 'at' | 'replyTo' | 'text'>;
// A group request with one participant still needs a second friend. Only a
// verified one-to-one conversation has a single-person confirmation.
export function allHearts(p: Plan) {
  const solo = p.bot && p.group === false && !p.openInvite && p.participants.length === 1;
  return (solo || p.participants.length >= 2) && p.participants.every((id) => p.yes.includes(id));
}
export function acceptsReaction(p: Plan, m: Reaction, now: string) {
  return (
    !!m.replyTo &&
    p.promptId === m.replyTo &&
    p.promptAt &&
    Date.parse(p.promptAt) <= Date.parse(m.at) &&
    Date.parse(p.startsAt) > Date.parse(now) &&
    ['confirming', 'confirmed', 'checking', 'reconfirmed'].includes(p.status)
  );
}

export function withdrawReaction(p: Plan, actor: string) {
  if (!p.reactionYes?.includes(actor)) return;
  p.reactionYes = p.reactionYes.filter((id) => id !== actor);
  p.yes = p.yes.filter((id) => id !== actor);
  if (p.openInvite && actor !== p.participants[0]) p.participants = p.participants.slice(0, 1);
  if (p.status === 'confirmed') p.status = 'confirming';
  if (p.status === 'reconfirmed') p.status = 'checking';
}

// The caller verifies the thread and resolves the provider's participant ID.
// Returning false means there was no change to persist.
export function applyReaction(p: Plan, actor: string, m: Reaction, removed = false) {
  const heart = isConfirmReaction(m.text);
  if (removed && !heart) return false;
  const withdrawn = removed || !heart;
  const last = p.reactionAt?.[actor];
  // If the provider timestamps a replacement and the heart identically,
  // withhold confirmation regardless of which event is delivered first.
  if (last && (last > m.at || (last === m.at && !withdrawn))) return false;
  if (!p.participants.includes(actor)) {
    if (!p.bot || !p.openInvite || p.participants.length !== 1 || actor === 'owner') return false;
    // A withdrawal can arrive before the guest's first heart. Keep the
    // timestamp without letting a withdrawal claim the open seat.
    if (!withdrawn) p.participants.push(actor);
  }
  (p.reactionAt ??= {})[actor] = m.at;
  if (withdrawn) {
    withdrawReaction(p, actor);
  } else if (!p.yes.includes(actor) && (p.status === 'confirming' || p.status === 'checking')) {
    (p.reactionYes ??= []).push(actor);
    p.yes.push(actor);
    if (allHearts(p)) p.status = p.status === 'checking' ? 'reconfirmed' : 'confirmed';
  }
  return true;
}
