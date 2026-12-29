import type { PoolClient } from 'pg';
import type { Chat, ProviderEvent, RemoteMessage } from '../provider';
import { channelOwner, isMetaChat, metaBinding } from './meta-config';
import { isStopCommand } from '../planner/evaluate';
import { allowed, clearData, mute, retainStops, owner, transaction, type Owner, type Thread } from './db';
import { enforcePause } from './enforcement';
import { cancelPausedControl } from './reminder-control';
import { requestSupport, supportKind } from './support';
import { addressedText } from './bot-address';
import { botHandle, directMessages, mac, scope, seal } from './config';

export function messageProof(m: RemoteMessage) {
  return mac('chat-proof', JSON.stringify([m.id, m.senderId, m.self, m.text]));
}

export function webhookKey(accountId: string, chatId: string) {
  return mac('webhook-chat', JSON.stringify([accountId, chatId]));
}

// A previously selected thread can predate inbox authorization. A restored
// exclusion can also have a start time later than inbox authorization.
export function activeStart(org: Owner, t: Thread): Date {
  if (t.bot_approved && !t.is_group && org.bot_direct_since && directMessages())
    return new Date(Math.max(+org.bot_direct_since, +(org.enabled_at ?? 0), +t.started_at));
  return org.all_chats && scope() === 'inbox' && org.enabled_at && org.enabled_at > t.started_at
    ? org.enabled_at
    : t.started_at;
}

// Serialize enqueueing with the short transaction that commits an alias and
// moves its pending events. Never wait here for a provider lookup.
export async function lockRoute(c: PoolClient, key: string) {
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
}

// A direct ID and a verified alternate ID must not point to different chats.
export async function route(c: PoolClient, chatId: string, key: string): Promise<Thread | null | undefined> {
  const result = await c.query<Thread>(
    `SELECT * FROM threads WHERE id=$1 OR id=(
       SELECT chat_id FROM chat_routes WHERE verified AND webhook_key=$2
     )`,
    [chatId, key],
  );
  return result.rows.length > 1 ? null : result.rows[0];
}

export async function addThread(c: PoolClient, chat: Chat, selected: boolean, startedAt: Date) {
  await c.query(
    `INSERT INTO threads(id,name,is_group,selected,started_at)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,
    [chat.id, chat.name, chat.group, selected, startedAt],
  );
}

export async function ingest(event: ProviderEvent) {
  if (!('message' in event)) {
    if (scope() === 'bot' && event.restriction) return enforcePause(event.accountId, 'account_locked');
    await transaction(async (c) => {
      const org = await owner(c, true);
      if (event.kind === 'connected' && event.state) {
        await c.query(
          `UPDATE auth_attempt SET signed_id=$1 WHERE state=$2 AND expires_at>now()
          AND (expected_id IS NULL OR expected_id=$1) AND signed_id IS NULL`,
          [event.accountId, event.state],
        );
      }
      if (org.account_id !== event.accountId) return;
      if (event.kind === 'removed') return clearData(c);
      // A running or unlocked signal alone never proves that our original
      // Instagram identity is back. Only a live account check can resume it.
      if (event.kind === 'connected') return;
      if (scope() === 'bot') await c.query('DELETE FROM bot_direct_probes');
      if (event.kind === 'interrupted' && !org.active) {
        // A newer outage invalidates an in-flight check, but can never
        // make a disconnected account eligible for automatic recovery.
        await c.query(`UPDATE organizer SET recovery_after=greatest(recovery_after,clock_timestamp()+interval '60 seconds')
          WHERE interrupted AND recovery_after>now()`);
        return;
      }
      await retainStops(c);
      const split = !!org.meta_dm_key && org.meta_dm_key === metaBinding(org) && !!org.meta_dm_since;
      await c.query('UPDATE organizer SET active=false, interrupted=$1, unipile_offline=$2', [
        event.kind === 'interrupted',
        split,
      ]);
      if (split) {
        await c.query(`UPDATE events SET body=NULL WHERE chat_id NOT LIKE 'meta:%';
          UPDATE threads SET history=NULL,history_until=NULL WHERE id NOT LIKE 'meta:%';
          DELETE FROM chat_routes WHERE NOT verified AND chat_id NOT LIKE 'meta:%'`);
        return;
      }
      await c.query(`UPDATE events SET body=NULL;
        UPDATE threads SET history=NULL,history_until=NULL;
        DELETE FROM chat_routes WHERE NOT verified`);
    });
    return;
  }
  // A Unipile notification cannot impersonate the Meta-only namespace.
  if (scope() === 'bot' && isMetaChat(event.message.chatId)) return;
  return transaction(async (c) => {
    await ingestMessage(c, event);
  });
}

export async function ingestMessage(
  c: PoolClient,
  event: Extract<ProviderEvent, { message: RemoteMessage }>,
  meta = false,
) {
  const m = event.message;
  const key = webhookKey(event.accountId, m.chatId);
  await lockRoute(c, key);
  const shared = await owner(c);
  const org = meta ? channelOwner(shared, m.chatId) : shared;
  if (meta && (!org.meta_dm_key || !isMetaChat(m.chatId))) return;
  if (!meta && org.meta_dm_key) {
    const known = await route(c, m.chatId, key);
    if (known && !known.is_group) return;
  }
  if (event.accountId !== org.account_id || !org.enabled_at || scope() === 'off') return;
  if (org.paused || !org.active) {
    if (
      scope() !== 'bot' ||
      event.kind !== 'new' ||
      m.self ||
      m.senderId === org.self_id ||
      m.profileId === org.self_id
    )
      return;
    const known = await route(c, m.chatId, key);
    if (!known?.bot_approved || !(Date.parse(m.at) >= +activeStart(org, known))) return;
    const senderId = mac('participant', JSON.stringify([known.id, m.senderId]));
    if (!known.is_group && senderId !== known.direct_peer) return;
    const handle = botHandle(org.bot_handle) || '';
    // Never queue a reply or require a provider read during a safety hold.
    const command = addressedText(m.text, handle) ?? m.text;
    if (!known.is_group && !m.voice && supportKind(command) === 'delete')
      await requestSupport(c, known, senderId, m.id, 'delete');
    if (known.stopped) return;
    if (isStopCommand(command)) return mute(c, known.id, true);
    if (handle && known.selected && !known.muted)
      await cancelPausedControl(
        c,
        known,
        { id: m.id, text: m.text, at: m.at, replyTo: m.replyTo, senderId },
        handle,
      );
    return;
  }
  const full = org.all_chats && scope() === 'inbox';
  const t = await route(c, m.chatId, key);
  const botPeer =
    t?.bot_approved &&
    !m.self &&
    m.senderId !== org.self_id &&
    m.profileId !== org.self_id &&
    (t.is_group || mac('participant', JSON.stringify([t.id, m.senderId])) === t.direct_peer);
  // A verified DM may still request privacy review after STOP. This never
  // reopens the messaging window, queues a reply or saves the request text.
  if (
    scope() === 'bot' &&
    botPeer &&
    t &&
    !t.is_group &&
    (t.stopped || t.muted) &&
    event.kind === 'new' &&
    !m.voice &&
    Date.parse(m.at) >= +activeStart(org, t) &&
    supportKind(addressedText(m.text, botHandle(org.bot_handle) || '') ?? m.text) === 'delete'
  ) {
    await requestSupport(c, t, t.direct_peer!, m.id, 'delete');
    return;
  }
  // A participant may opt out while the organizer has the chat turned
  // off. Record only the opt-out flag for a known, unambiguous route.
  if (
    (full || (scope() === 'bot' && botPeer)) &&
    t?.muted &&
    !t.stopped &&
    event.kind === 'new' &&
    Date.parse(m.at) >= activeStart(org, t).getTime() &&
    isStopCommand(
      t.bot_approved ? (addressedText(m.text, botHandle(org.bot_handle) || '') ?? m.text) : m.text,
    )
  ) {
    await c.query('UPDATE threads SET stopped=true WHERE id=$1 AND muted', [t.id]);
    return;
  }
  if (t === null || (t && !allowed(org, t))) return;
  if (
    t?.bot_approved &&
    !t.is_group &&
    event.kind === 'new' &&
    (m.self || mac('participant', JSON.stringify([t.id, m.senderId])) !== t.direct_peer)
  )
    return;
  if (Date.parse(m.at) < (t ? activeStart(org, t) : org.enabled_at).getTime() && event.kind === 'new') return;
  // A peer may also speak in groups. Their sender ID alone never authorizes
  // storing their message or sending to an unknown thread. Wake a worker to
  // compare a keyed proof against the selected conversations.
  if (!t && !full) {
    if (event.kind !== 'new' || m.self) return;
    if (
      !org.meta_dm_key &&
      directMessages() &&
      org.bot_direct_since &&
      !org.all_chats &&
      m.senderId !== org.self_id &&
      Date.parse(m.at) >= +org.bot_direct_since &&
      Math.abs(Date.now() - Date.parse(m.at)) <= 300000
    ) {
      // Unknown webhook IDs include unapproved groups. Never retain the
      // text, transcript or sender while determining the conversation type.
      await c.query(
        `INSERT INTO bot_direct_probes(event_id,account_id,chat_id,message_id,proof,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [event.eventId, event.accountId, m.chatId, m.id, messageProof(m), m.at],
      );
    }
    await c.query(
      `INSERT INTO chat_routes(chat_id,webhook_key,proof)
       SELECT id,$2,$3 FROM threads t WHERE selected AND NOT muted AND bot_approved=$7 AND
       ((NOT is_group AND NOT $7 AND id=$1) OR (is_group AND $6))
       AND started_at<=$4 AND EXISTS (SELECT 1 FROM organizer WHERE account_id=$5 AND active AND NOT paused)
       AND NOT EXISTS (SELECT 1 FROM chat_routes r WHERE
         (r.chat_id=t.id AND r.verified) OR (r.chat_id<>t.id AND r.webhook_key=$2))
       ORDER BY is_group LIMIT 1
       ON CONFLICT(chat_id) DO UPDATE SET webhook_key=$2,proof=$3,created_at=now(),attempts=0,
        run_at=greatest(now(),chat_routes.run_at)
       WHERE NOT chat_routes.verified AND chat_routes.proof IS NULL`,
      [m.senderId, key, messageProof(m), m.at, event.accountId, scope() !== 'pilot', scope() === 'bot'],
    );
    return;
  }
  // An emoji or removal by itself cannot start monitoring a conversation.
  // Preserve changes that race an already-queued first message.
  if (
    !t &&
    event.kind !== 'new' &&
    !(
      await c.query('SELECT 1 FROM events WHERE account_id=$1 AND chat_id=$2 AND body IS NOT NULL LIMIT 1', [
        event.accountId,
        m.chatId,
      ])
    ).rowCount
  )
    return;
  const chatId = t?.id ?? m.chatId;
  const payload = seal(chatId, { ...event, message: { ...m, chatId } });
  const verifiedStop =
    scope() === 'bot' &&
    botPeer &&
    event.kind === 'new' &&
    isStopCommand(addressedText(m.text, botHandle(org.bot_handle) || '') ?? m.text);
  const unresolvedStop = !t && event.kind === 'new' && isStopCommand(m.text);
  // A slow message.new can catch up while we verify a reply recovered
  // from history. A committed mark for the same ID and content means
  // this is a replay, not new work that should restart verification.
  // Edits, deletions, reactions and stop commands stay on the normal path.
  const replayDigest =
    t?.bot_approved &&
    event.kind === 'new' &&
    !m.self &&
    !isStopCommand(addressedText(m.text, botHandle(org.bot_handle) || '') ?? m.text)
      ? mac('content', m.text)
      : null;
  const inserted = await c.query(
    `INSERT INTO events(id,account_id,chat_id,occurred_at,body,run_at,stop_candidate)
    SELECT $1,$2,$3,$4,$5,now()+$7*interval '1 millisecond',$6
    WHERE EXISTS (SELECT 1 FROM organizer WHERE account_id=$2 AND NOT paused
      AND (active OR (unipile_offline AND meta_dm_key=$10 AND $3 LIKE 'meta:%')))
      AND NOT EXISTS (SELECT 1 FROM message_marks
                      WHERE chat_id=$3 AND message_id=$8 AND digest=$9)
    ON CONFLICT DO NOTHING`,
    [
      event.eventId,
      event.accountId,
      chatId,
      m.at,
      payload,
      unresolvedStop ? '' : verifiedStop ? chatId : null,
      t?.bot_approved ? 0 : 350,
      m.id,
      replayDigest,
      meta ? org.meta_dm_key : null,
    ],
  );
  return inserted.rowCount === 1;
}
