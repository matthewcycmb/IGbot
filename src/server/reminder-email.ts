import type { PoolClient } from 'pg';
import { localZone } from '../zone';
import type { ChatReminder } from './chat-reminders';
import { mac, open, seal } from './config';
import { controlDb, transaction, type Delivery, type Owner, type Thread } from './db';
import { enforcementActive } from './enforcement';
import { isMetaChat, metaChatId, metaReady } from './meta-config';
import { reminderInvite } from './meta-client';
import { createSetupInvite, readPreferences, setupEnabled, verifiedReceiptEmail } from './personal-setup';
import { receiptEmailAvailable, sendReminderMail } from './receipt-email';
import { reserveReceiptMail } from './receipt-mail-limits';
import { pendingFor } from './reconcile';

export const reminderMailAvailable = () => setupEnabled() && receiptEmailAvailable();

// An email verified in setup proves ownership of an address, not permission
// to send a reminder. Only an explicit private request can save this grant.
function reminderActor(t: Thread) {
  if (!reminderMailAvailable() || !isMetaChat(t.id) || t.is_group || !t.meta_recipient) return;
  const peer = open<string>(t.id, t.meta_recipient);
  if (
    metaChatId(process.env.META_IG_ACCOUNT_ID!, peer) !== t.id ||
    t.direct_peer !== mac('participant', JSON.stringify([t.id, peer]))
  )
    return;
  return mac('reservation-actor', peer);
}

export async function reminderEmailInvite(c: PoolClient, t: Thread) {
  const actor = reminderActor(t);
  if (!actor) return { text: 'Email reminders aren’t available here.' };
  // Don't invalidate a setup page the customer is currently using.
  const active = await c.query(
    `SELECT 1 FROM bot_setup_sessions WHERE actor_key=$1 AND browser_key IS NOT NULL
     AND attempts<5 AND expires_at>clock_timestamp() FOR UPDATE`,
    [actor],
  );
  if (active.rowCount)
    return { text: 'Finish verifying your email on the setup page, then reply “email reminder” here.' };
  // A plain fragment link is usable in both Instagram Web and the native app.
  return {
    text: reminderInvite,
    setupToken: await createSetupInvite(c, t.id, actor),
    plainSetupLink: true,
    omitQuote: true as const,
  };
}

export async function reminderDestination(c: PoolClient, t: Thread, lock = false) {
  const actor = reminderActor(t);
  if (!actor) return;
  if (
    lock &&
    !(await c.query('SELECT 1 FROM bot_customer_profiles WHERE actor_key=$1 FOR SHARE', [actor])).rowCount
  )
    return;
  const profile = await readPreferences(c, actor);
  const to = verifiedReceiptEmail(profile);
  if (!to || !profile?.emailReceiptOptIn) return;
  return {
    to,
    grant: mac('reminder-grant', JSON.stringify([actor, to, profile.emailReceiptOptIn.verifiedAt])),
  };
}

// Keep proof with the sealed reminder. Ordinary DM delivery rows are purged
// after 30 days. A failed or superseded acknowledgment never enables email.
export async function acknowledgeReminderMail(c: PoolClient, chat: string, plan: string, request: string) {
  const {
    rows: [row],
  } = await c.query<{ reply_body: Buffer }>(
    `SELECT reply_body FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND revision=1
     AND kind='chat_reminder' AND status='pending' AND reply_body IS NOT NULL FOR UPDATE`,
    [chat, plan],
  );
  if (!row) return;
  const saved = open<ChatReminder>(chat, row.reply_body);
  if (
    saved.email?.request !== request ||
    saved.quoteId !== plan ||
    Date.now() >= Date.parse(saved.email.dueAt)
  )
    return;
  saved.email.acknowledged = true;
  await c.query(
    `UPDATE deliveries SET reply_body=$3 WHERE chat_id=$1 AND plan_id=$2 AND revision=1 AND kind='chat_reminder'`,
    [chat, plan, seal(chat, saved)],
  );
}

// The usual delivery claim has already committed and the chat and delivery
// are locked. Never fall through to Instagram, including on an unknown send.
export async function deliverReminderMail(
  c: PoolClient,
  owner: Owner,
  t: Thread,
  d: Delivery,
  reminder: ChatReminder,
): Promise<'sent' | 'cancelled' | 'pending' | 'unavailable'> {
  const approval = reminder.email;
  if (
    !approval?.acknowledged ||
    !metaReady(owner) ||
    reminder.requester !== t.direct_peer ||
    approval.dueAt !== d.due_at.toISOString() ||
    d.due_at.getTime() <= Date.parse(reminder.sourceAt)
  )
    return 'cancelled';
  const destination = await reminderDestination(c, t, true);
  if (!destination || destination.grant !== approval.grant) return 'cancelled';
  const sources = [d.plan_id, reminder.originalId, approval.request];
  const revoked = await c.query(
    `SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=ANY($2::text[]) AND digest IS NULL
     UNION ALL SELECT 1 FROM bot_meta_invalid WHERE credential=$3`,
    [t.id, sources, owner.meta_credential],
  );
  if (revoked.rowCount || (await enforcementActive())) return 'cancelled';
  // Charge the existing customer mail budget without holding its global row
  // lock while waiting for the provider. Keep only this chat/profile locked.
  const reserved = await transaction(
    (ledger) => reserveReceiptMail(ledger, destination.to, 'receipt'),
    controlDb(),
  );
  if (!reserved) return 'unavailable';
  if ((await c.query(pendingFor('$1') + ' LIMIT 1', [t.id])).rowCount) return 'pending';
  const when = d.due_at.toLocaleString('en-US', {
    timeZone: localZone(approval.zone, approval.dueAt),
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const text = reminder.text + '\n\nScheduled for ' + when + ' (' + approval.zone + ').';
  const id = mac('reminder-email', JSON.stringify([t.id, d.plan_id, d.revision]));
  const age = Date.now() - +d.due_at;
  if (age < 0) return 'pending';
  if (age >= 300_000) return 'unavailable';
  return (await sendReminderMail(destination.to, id, text)) ? 'sent' : 'unavailable';
}
