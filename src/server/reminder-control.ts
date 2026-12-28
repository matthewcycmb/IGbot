import type { PoolClient } from 'pg';
import { evaluate, type Message, type Plan } from '../planner';
import { cancelDraft, isDraftCancellation } from './bot-actions';
import { addressedText } from './bot-address';
import { cancelChatReminder, isChatReminderCancellation } from './chat-reminders';
import type { Thread } from './db';

// Only use an authenticated event routed to a known thread. No history fetch,
// typing indicator or model is needed to withdraw an existing reminder.
export async function cancelReminderControl(
  c: PoolClient,
  t: Thread,
  latest: Message,
  handle: string,
  called = false,
  addressed = addressedText(latest.text, handle),
) {
  if (
    !t.bot_approved ||
    latest.senderId === 'owner' ||
    (!t.is_group && latest.senderId !== t.direct_peer) ||
    addressed === latest.text
  )
    return;
  const command = (addressed ?? latest.text).trim();
  if (!isChatReminderCancellation(command)) return;
  if (t.is_group && addressed === undefined && !called && !command.startsWith('/')) {
    // A late swipe can arrive after the acknowledgement left local history.
    if (!latest.replyTo) return;
    const ack = await c.query(
      "SELECT 1 FROM deliveries WHERE chat_id=$1 AND provider_id=$2 AND kind='reply' AND status='sent' LIMIT 1",
      [t.id, latest.replyTo],
    );
    if (!ack.rowCount) return;
  }
  return cancelChatReminder(c, t, latest);
}

// The planner also understands edits, invitations and agreements. Under
// a cap the only permitted transitions are withdrawals by a participant.
export function withdrawnPlans(before: Plan[], after: Plan[], latest: Message) {
  return after.filter((p) => {
    const prior = before.find((old) => old.id === p.id);
    return (
      prior?.participants.includes(latest.senderId) &&
      p.evidence.includes(latest.id) &&
      (['cancelled', 'declined', 'deciding'].includes(p.status) || !p.participants.includes(latest.senderId))
    );
  });
}

// During an account hold accept only local, explicit withdrawals. Never
// enqueue a reply, preserve a transcript or contact a merchant or Instagram.
export async function cancelPausedControl(c: PoolClient, known: Thread, latest: Message, handle: string) {
  const addressed = addressedText(latest.text, handle);
  const command = (addressed ?? latest.text).trim();
  const reminder = isChatReminderCancellation(command);
  const draft = isDraftCancellation(command);
  const bare = /^\/?cancel[.!? ]*$/i.test(command);
  if (addressed === latest.text || !(reminder || draft || /\bcancel\b/i.test(command))) return;
  const {
    rows: [t],
  } = await c.query<Thread>(
    'SELECT * FROM threads WHERE id=$1 AND selected AND bot_approved AND NOT muted AND NOT stopped AND started_at<=$2 FOR UPDATE',
    [known.id, latest.at],
  );
  if (!t || latest.senderId === 'owner' || (!t.is_group && t.direct_peer !== latest.senderId)) return;
  if (t.is_group && addressed === undefined && !command.startsWith('/')) {
    if (!latest.replyTo) return;
    const sent = await c.query(
      "SELECT 1 FROM deliveries WHERE chat_id=$1 AND provider_id=$2 AND status='sent' LIMIT 1",
      [t.id, latest.replyTo],
    );
    if (!sent.rowCount) return;
  }
  // A redelivered webhook must never cancel the next request in the queue.
  const mark = await c.query(
    'INSERT INTO message_marks(chat_id,message_id,digest) VALUES($1,$2,NULL) ON CONFLICT DO NOTHING',
    [t.id, latest.id],
  );
  if (!mark.rowCount) return;
  if (reminder) {
    await cancelChatReminder(c, t, latest);
    return;
  }
  if (draft || bare) {
    const form = await c.query(
      "DELETE FROM bot_actions WHERE chat_id=$1 AND requester=$2 AND state='draft'",
      [t.id, 'form:' + latest.senderId],
    );
    if (form.rowCount) return;
    if (draft) {
      await cancelDraft(c, t, latest);
      return;
    }
  }
  const participant = t.plans.find((p) => p.participants.includes(latest.senderId));
  if (!participant) return;
  const { plans } = await evaluate(
    {
      history: [{ ...latest, text: command }],
      bot: true,
      plans: t.plans,
      timeZone: participant.timeZone,
      now: new Date().toISOString(),
      backfill: false,
      organizer: handle,
      group: t.is_group,
    },
    null,
  );
  const withdrawn = withdrawnPlans(t.plans, plans, latest);
  if (!withdrawn.length) return;
  for (const p of withdrawn) delete p.followUp;
  await c.query('UPDATE threads SET plans=$2,changed_at=now() WHERE id=$1', [t.id, JSON.stringify(plans)]);
  await c.query(
    "UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1 AND plan_id=ANY($2::text[]) AND status IN ('pending','sending')",
    [t.id, withdrawn.map((p) => p.id)],
  );
}
