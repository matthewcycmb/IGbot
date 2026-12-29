import { mac, seal } from './config';
import { reserveBudget } from './db';

export const bookingTimeKey = (actor: string, start: string) =>
  'salon:' + mac('salon-time', JSON.stringify([actor, Date.parse(start)]));

// A durable commit immediately before the first write survives a dropped
// receipt or a worker restart. All three checkout channels acquire the same
// lock, even if the customer starts a new conversation or changes provider.
export async function claimBooking(id: string, actor: string, chat: string, start: string) {
  const at = Date.parse(start);
  if (!(at > Date.now())) return false;
  return reserveBudget('browser', async (c) => {
    const result = await c.query(
      `INSERT INTO bot_booking_attempts(action_id,phase,actor_key,chat_key,source_key,slot)
       SELECT $1,'submit',$2,$3,$4,$5 WHERE NOT EXISTS
       (SELECT 1 FROM bot_booking_attempts WHERE source_key=$4 AND attempted_at>now()-interval '24 hours')
       ON CONFLICT DO NOTHING`,
      [
        id,
        actor,
        mac('reservation-chat', chat),
        bookingTimeKey(actor, start),
        seal('booking-time:' + id, at),
      ],
    );
    return result.rowCount === 1;
  });
}
