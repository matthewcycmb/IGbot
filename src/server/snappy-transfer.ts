import type { PoolClient } from 'pg';
import { equal, mac, open, origin, seal, token } from './config';
import { transaction, type Owner, type Thread } from './db';
import { channelOwner, isMetaChat, metaMode, metaReady } from './meta-config';
import { snappyPartyLimit } from './big-way';
import { pendingFor } from './reconcile';
import { validFormValue, type FormValues } from './request-form';
import { enabledBranch } from './waitlist';

type Transfer = {
  chat: string;
  peer: string;
  marks: { id: string; digest: string }[];
  source: string;
  url: string;
  party: number;
  name: string;
  prefix: string;
  proof: string;
};

function enabled(chat: string) {
  return isMetaChat(chat) && metaMode() === 'active' && /^https:\/\/[a-z0-9.-]+$/.test(origin());
}

// Only called after validating the exact notice, answers and party against
// live DM history. The invitation is neither a receipt nor a retry capability.
export async function offerWaitlist(
  c: PoolClient,
  t: Thread,
  url: string,
  values: FormValues,
  source: string,
  marks: { message_id: string; digest: string | null }[],
) {
  const { name, phone, partySize } = values;
  const party = Number(partySize);
  const digits = phone?.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (
    !enabled(t.id) ||
    !t.direct_peer ||
    t.is_group ||
    !t.meta_recipient ||
    !enabledBranch(url) ||
    !name ||
    !validFormValue('name', name) ||
    !digits ||
    !/^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ||
    !partySize ||
    !validFormValue('partySize', partySize) ||
    party > snappyPartyLimit(url) ||
    !marks.some((m) => m.message_id === source) ||
    !marks.every((m) => m.digest)
  )
    return;
  const raw = token();
  const key = mac('waitlist-link', raw);
  // A forwarded link alone must not reveal contact details. Keep only the
  // national prefix and a keyed check of the four digits the guest supplies.
  const data: Transfer = {
    chat: t.id,
    peer: t.direct_peer,
    source,
    url,
    party,
    name,
    marks: marks.map((m) => ({ id: m.message_id, digest: m.digest! })),
    prefix: digits.slice(0, 6),
    proof: mac('waitlist-mobile', key + digits.slice(-4)),
  };
  await c.query(
    "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES($1,$2,clock_timestamp()+interval '5 minutes')",
    [key, seal('waitlist:' + key, data)],
  );
  return origin() + '/waitlist#' + raw;
}

// A wrong suffix consumes the invitation too. The browser can continue
// only with the original branch. There is no server-side merchant call.
export async function takeWaitlist(raw: string, digits: string) {
  if (!/^[\w-]{43}$/.test(raw) || !/^\d{4}$/.test(digits)) return;
  const key = mac('waitlist-link', raw);
  return transaction(async (c) => {
    const row = (
      await c.query<{ payload: Buffer }>(
        'DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() RETURNING payload',
        [key],
      )
    ).rows[0];
    if (!row) return;
    const data = open<Transfer>('waitlist:' + key, row.payload);
    const branch = enabledBranch(data.url);
    if (
      !branch ||
      !enabled(data.chat) ||
      data.party > snappyPartyLimit(data.url) ||
      !equal(data.proof, mac('waitlist-mobile', key + digits))
    )
      return;
    // A STOP, deletion, edit, newer request, failed DM or disconnected
    // channel invalidates the invitation, including while the app is open.
    const owner = (
      await c.query<Owner>(
        `SELECT o.* FROM threads t JOIN organizer o ON o.singleton
       JOIN message_marks m ON m.chat_id=t.id AND m.message_id=$2
       JOIN deliveries d ON d.chat_id=t.id AND d.plan_id=m.message_id AND d.kind='reply' AND d.status='sent'
       WHERE t.id=$1 AND t.direct_peer=$3 AND NOT t.is_group AND t.meta_recipient IS NOT NULL
       AND t.selected AND t.bot_approved AND NOT t.stopped AND NOT t.muted AND NOT t.support_paused
       AND t.started_at<=m.recorded_at AND NOT o.paused AND NOT o.all_chats
       AND o.bot_direct_since<=m.recorded_at AND o.meta_dm_since<=m.recorded_at
       AND NOT EXISTS(SELECT 1 FROM bot_enforcement)
       AND NOT EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS s(id text,digest text)
         WHERE NOT EXISTS(SELECT 1 FROM message_marks k
           WHERE k.chat_id=t.id AND k.message_id=s.id AND k.digest=s.digest))
       AND NOT EXISTS(SELECT 1 FROM message_marks n WHERE n.chat_id=t.id AND n.recorded_at>=m.recorded_at
         AND n.message_id<>m.message_id AND n.message_id IS DISTINCT FROM d.provider_id)
       AND NOT EXISTS(${pendingFor('$1')}) LIMIT 1 FOR SHARE OF t`,
        [data.chat, data.source, data.peer, JSON.stringify(data.marks)],
      )
    ).rows[0];
    if (!owner || !metaReady(owner)) return;
    const channel = channelOwner(owner, data.chat);
    if (channel.active && !channel.interrupted)
      return { branch: branch[0], party: data.party, url: data.url, name: data.name, prefix: data.prefix };
  });
}
