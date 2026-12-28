import { createHash } from 'node:crypto';
import { createReminderCalendar } from '../calendar';
import type { ChatReminder } from './chat-reminders';
import { cloudActive, inCloud } from './cloud-control';
import { directMessages, open, origin, seal } from './config';
import { allowed, db, owner, type Thread } from './db';
import { activeStart } from './inbox';
import { channelOwner } from './meta-config';
import { pendingFor } from './reconcile';

const purpose = 'hugo-calendar-link-v1';
export const calendarDmOnly =
  'For a private calendar alert, DM me the reminder with “, add to calendar” at the end.';

type Claim = {
  chat: string;
  plan: string;
  original?: string;
  request: string;
  expires: number;
  compact?: true;
};

// Up to three 512-character Graph message IDs can be bound to one link.
// Keep the encrypted capability short without truncating or discarding IDs.
const fingerprint = (id: string) => createHash('sha256').update(id).digest('hex');

// Only an explicit DM request can mint a capability. Keep the grant with
// the sealed, pending delivery so cancellation and opt-out revoke it too.
export function calendarLink(thread: Thread, message: ChatReminder, request: string, due: Date, now: string) {
  if (thread.is_group) return calendarDmOnly;
  const host = origin();
  if (
    !directMessages() ||
    !thread.bot_approved ||
    !thread.direct_peer ||
    message.requester !== thread.direct_peer ||
    !message.quoteId ||
    !host.startsWith('https://') ||
    URL.parse(host)?.origin !== host
  )
    return 'Calendar links aren’t available here.';
  const expires = Math.min(+due, Date.parse(now) + 86_400_000);
  const claim: Claim = {
    chat: thread.id,
    plan: message.quoteId,
    original: message.originalId,
    request,
    expires,
  };
  const url = () => host + '/reminder#' + seal(purpose, claim).toString('base64url');
  let link = url();
  if (link.length > 700) {
    claim.compact = true;
    claim.plan = fingerprint(claim.plan);
    claim.request = fingerprint(claim.request);
    if (claim.original) claim.original = fingerprint(claim.original);
    link = url();
  }
  if (link.length > 700) return 'Calendar links aren’t available here.';
  message.calendar = { request, expires };
  return 'Add to Calendar · private link, good for up to 24h or until it’s due\n' + link;
}

export async function reminderCalendar(key: string) {
  if (!directMessages() || !/^[\w-]{40,700}$/.test(key)) return;
  let claim: Claim;
  try {
    const bytes = Buffer.from(key, 'base64url');
    if (bytes.toString('base64url') !== key) return;
    claim = open<Claim>(purpose, bytes);
  } catch {
    return;
  }
  if (!(claim?.expires > Date.now()) || !claim.chat || !claim.plan || !claim.request) return;
  if (inCloud() && !(await cloudActive())) return;
  const shared = await owner();
  if (!shared) return;
  const org = channelOwner(shared, claim.chat);
  const column = (id: 'd.plan_id' | 'message_id') =>
    claim.compact ? `encode(sha256(convert_to(${id},'UTF8')),'hex')` : id;
  const boundId = (id?: string) => (claim.compact && id ? fingerprint(id) : id);
  // Recheck the current grant, cancellation, pending opt-outs and edits in
  // one database snapshot. No task text is embedded in a download link.
  const row = (
    await db().query<Thread & { reply_body: Buffer; due_at: Date }>(
      `SELECT t.*,d.reply_body,d.due_at FROM deliveries d JOIN threads t ON t.id=d.chat_id
     WHERE d.chat_id=$1 AND ${column('d.plan_id')}=$2 AND d.revision=1 AND d.kind='chat_reminder'
       AND d.status='pending' AND d.reply_body IS NOT NULL AND d.due_at>clock_timestamp()
       AND t.bot_approved AND NOT t.is_group
       AND NOT EXISTS (SELECT 1 FROM message_marks WHERE chat_id=$1 AND digest IS NULL AND ${column('message_id')}=ANY($3::text[]))
       AND NOT EXISTS (${pendingFor('$1')})`,
      [claim.chat, claim.plan, [claim.plan, claim.request, claim.original]],
    )
  ).rows[0];
  if (!row || !allowed(org, row) || claim.expires <= Date.now()) return;
  const message = open<ChatReminder>(row.id, row.reply_body);
  if (
    !message.calendar ||
    boundId(message.calendar.request) !== claim.request ||
    message.calendar.expires !== claim.expires ||
    boundId(message.quoteId) !== claim.plan ||
    boundId(message.originalId) !== claim.original ||
    !(Date.parse(message.sourceAt) >= +activeStart(org, row)) ||
    message.requester !== row.direct_peer
  )
    return;
  const task = message.text.split('\n').slice(1).join(' ');
  return createReminderCalendar(
    JSON.stringify([row.id, message.quoteId, message.sourceAt]),
    task,
    row.due_at,
    new Date(),
  );
}
