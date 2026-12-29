import type { PoolClient } from 'pg';
import { mac, scope } from './config';
import { db, type Thread } from './db';

const titles = { human: 'Human handoff', delete: 'Deletion request', problem: 'Problem report' };
type Kind = keyof typeof titles;

// Match commands, never incidental mentions or questions about the policy.
// Reports can include details in Instagram. Do not copy them into the ticket.
export function supportKind(text: string): Kind | undefined {
  const command = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^\/?(?:please,? )?/i, '');
  if (/^(?:can i )?(?:talk|speak) to (?:a )?(?:human|person)(?: please)?[.!?]*$/i.test(command))
    return 'human';
  if (/^report a problem(?:[.!?]*| *[:—–-].*)$/i.test(command)) return 'problem';
  if (
    /^(?:privacy request *[:—–-] *)?delete my (?:hugo )?data(?: please)?(?:[.!?]*|[.,:—–-] .*)$/i.test(
      command,
    )
  )
    return 'delete';
}

// Caller verifies the sender, route and timestamp. Ticket and acknowledgement
// share the incoming message transaction. No provider IDs in the dashboard.
export async function requestSupport(
  c: PoolClient,
  t: Thread,
  requester: string,
  messageId: string,
  kind: Kind,
) {
  const reference = Buffer.from(mac('support-request', JSON.stringify([t.id, messageId, kind])), 'base64url')
    .toString('hex')
    .slice(0, 16);
  const created = await c.query(
    'INSERT INTO bot_support_requests(reference,chat_id,requester,kind) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [reference, t.id, requester, kind],
  );
  if (!created.rowCount) return;
  const ref = ' Ref ' + reference;
  if (t.is_group)
    return 'I’ve sent your request to the team. DM @hugothedog.co privately with this reference.' + ref;
  if (kind === 'delete')
    return 'I’ve sent your deletion request for review. Your data hasn’t been deleted yet.' + ref;
  if (kind === 'problem') return 'I’ve logged your report for the team. They can review this DM.' + ref;

  // Pause chat replies, including already queued ones at dispatch. Explicitly
  // scheduled reminders and STOP/cancellation commands still work.
  await c.query('UPDATE threads SET support_paused=true,history=NULL,history_until=NULL WHERE id=$1', [t.id]);
  await c.query("DELETE FROM bot_actions WHERE chat_id=$1 AND state IN ('draft','ready','quoted')", [t.id]);
  return 'I’ve asked a person to take over. My chat replies are paused. You can leave details here.' + ref;
}

export async function pendingSupport() {
  if (scope() !== 'bot') return [];
  try {
    const query = {
      text: `SELECT r.reference,r.kind,r.opened_at,t.is_group FROM bot_support_requests r
        JOIN threads t ON t.id=r.chat_id WHERE r.resolved_at IS NULL ORDER BY r.opened_at LIMIT 50`,
      query_timeout: 1500,
    };
    const { rows } = await db().query<{ reference: string; kind: Kind; opened_at: Date; is_group: boolean }>(
      query,
    );
    return rows.map(({ reference, kind, opened_at, is_group }) => ({
      reference,
      title: titles[kind],
      at: opened_at.toISOString(),
      group: is_group,
      paused: kind === 'human' && !is_group,
    }));
  } catch {
    return null;
  }
}

export async function resolveSupport(c: PoolClient, reference: string) {
  // Lock thread first, matching inbound message processing. Never undo an
  // Instagram opt-out, a mute or an account-wide enforcement hold.
  const {
    rows: [ticket],
  } = await c.query<{ chat_id: string; kind: Kind }>(
    `SELECT r.chat_id,r.kind FROM bot_support_requests r JOIN threads t ON t.id=r.chat_id
      WHERE r.reference=$1 AND r.resolved_at IS NULL FOR UPDATE OF t,r`,
    [reference],
  );
  if (!ticket) return false;
  await c.query('UPDATE bot_support_requests SET resolved_at=now() WHERE reference=$1', [reference]);
  if (ticket.kind === 'human')
    await c.query('UPDATE threads SET support_paused=false WHERE id=$1 AND NOT is_group', [ticket.chat_id]);
  return true;
}
