import type { PoolClient } from 'pg';
import type { ProviderEvent, RemoteMessage } from '../provider';
import type { Thread } from './db';
import { mac, seal } from './config';

// The first stop on an unfamiliar webhook ID may have arrived between
// reservation and delivery. Hold only potential destinations while resolving
// it. As soon as there is a candidate only that chat waits for proof.
export function pendingFor(chatId: 'd.chat_id' | '$1') {
  // Callers only check existence. Separate the three alternatives so a
  // fresh, unanalysed queue can use the chat and stop indexes independently.
  return `SELECT 1 FROM events e WHERE e.body IS NOT NULL AND e.chat_id=${chatId}
    UNION ALL SELECT 1 FROM events e WHERE e.body IS NOT NULL AND e.stop_candidate=${chatId}
    UNION ALL SELECT 1 FROM events e WHERE e.body IS NOT NULL
      AND e.stop_candidate='' AND e.received_at>clock_timestamp()-interval '15 seconds'
      AND NOT EXISTS (SELECT 1 FROM chat_routes r WHERE r.chat_id=${chatId} AND r.verified)`;
}

export async function echo(c: PoolClient, m: RemoteMessage) {
  if (!m.self) return false;
  const res = await c.query(
    `SELECT 1 FROM deliveries WHERE chat_id=$1 AND
    (provider_id=$2 OR (digest=$3 AND attempted_at BETWEEN $4::timestamptz-interval '5 minutes' AND $4::timestamptz+interval '5 minutes'))`,
    [m.chatId, m.id, mac('outbound', m.text), m.at],
  );
  return !!res.rowCount;
}

// Before a send, compare the latest provider messages against the events
// actually consumed. Missed webhooks (especially "stop") must be handled first.
export async function reconcile(c: PoolClient, accountId: string, t: Thread, remote: RemoteMessage[]) {
  const recent = remote.filter(
    (m) =>
      m.chatId === t.id && Date.parse(m.at) >= Math.max(t.started_at.getTime(), Date.now() - 7 * 86400000),
  );
  if (!recent.length) return;
  // One round trip for the entire provider page, including up to 20
  // outgoing echoes. Compare each individual digest and time (even if
  // an edited message shares its ID with a prior version).
  const { rows } = await c.query<{ idx: number; digest: string | null; known: boolean; sent: boolean }>(
    `SELECT (m.ordinality - 1)::int AS idx, marks.digest, marks.message_id IS NOT NULL AS known,
       m.outbound IS NOT NULL AND EXISTS(
         SELECT 1 FROM deliveries d WHERE d.chat_id=$1 AND
           (d.provider_id=m.id OR (d.digest=m.outbound AND d.attempted_at BETWEEN
           m.stamp-interval '5 minutes' AND m.stamp+interval '5 minutes'))
       ) AS sent
     FROM unnest($2::text[], $3::text[], $4::timestamptz[]) WITH ORDINALITY m(id,outbound,stamp,ordinality)
     LEFT JOIN message_marks marks ON marks.chat_id=$1 AND marks.message_id=m.id
     ORDER BY m.ordinality`,
    [
      t.id,
      recent.map((m) => m.id),
      recent.map((m) => (m.self ? mac('outbound', m.text) : null)),
      recent.map((m) => m.at),
    ],
  );
  for (const { idx, known, digest: seen, sent } of rows) {
    const m = recent[idx];
    const digest = mac('content', m.text);
    if (sent || (known && (seen === null || seen === digest))) continue;
    const eventId = mac('recovery', JSON.stringify([accountId, t.id, m.id, digest]));
    const event: ProviderEvent = { eventId, accountId, kind: seen ? 'update' : 'new', message: m };
    await c.query(
      `INSERT INTO events(id,account_id,chat_id,occurred_at,body,run_at)
      VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT DO NOTHING`,
      [eventId, accountId, t.id, m.at, seal(t.id, event)],
    );
  }
}
