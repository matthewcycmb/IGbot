import type { PoolClient } from 'pg';
import { mac, open, origin, scope, seal, token } from './config';
import { allowed, db, transaction, workerOwner, type Thread } from './db';
import { channelOwner, isMetaChat, metaMode } from './meta-config';
import { metaRecipient } from './meta-routing';
import { graph, recordGraphFailure, MetaAdmissionHold } from './meta-transport';
import { pendingFor } from './reconcile';
import { allowedTestChat } from './practice-order';
import { readPreferences, verifiedReceiptEmail } from './personal-setup';
import { confirmationImage, receiptDescription, type ConfirmationImage } from './confirmation-image';
import { receiptEmailAvailable, sendPracticeMail, sendReceiptMail } from './receipt-email';
import { reserveReceiptMail } from './receipt-mail-limits';

type Job = { details: ConfirmationImage; actor: string; grant?: string };
type Row = { id: string; chat_id: string; created_at: Date; payload: Buffer; photo: string; mail: string };
const binding = (id: string, chat: string) => 'receipt:' + id + ':' + chat;
const active = () => scope() === 'bot' && metaMode() === 'active' && /^https:\/\/[\w.-]+$/.test(origin());
const testAllowed = (chat: string, details: ConfirmationImage) =>
  allowedTestChat(chat) && details.kind === 'snappy' && details.storeId === 5065 && details.partySize === 4;
async function destination(c: PoolClient, actor: string) {
  if (!receiptEmailAvailable()) return;
  const profile = await readPreferences(c, actor);
  const to = verifiedReceiptEmail(profile);
  if (to)
    return {
      to,
      grant: mac('mail-grant', JSON.stringify([actor, to, profile!.emailReceiptOptIn!.verifiedAt])),
    };
}

// Only called with a structured result from the final merchant check, never
// from a generated answer, screenshot, chat history or booking intent.
export async function queueConfirmation(
  c: PoolClient,
  chat: string,
  peer: string,
  source: string,
  details: ConfirmationImage,
) {
  if (!active() || !isMetaChat(chat) || (details.practice && !testAllowed(chat, details))) return;
  const id = mac('booking-receipt', JSON.stringify([chat, source]));
  const actor = mac('reservation-actor', peer);
  await c.query('SAVEPOINT booking_receipt');
  try {
    const grant = details.practice ? undefined : (await destination(c, actor))?.grant;
    const result = await c.query(
      `INSERT INTO bot_booking_receipts(id,chat_id,payload,photo,mail)
       VALUES ($1,$2,$3,'pending',$4) ON CONFLICT DO NOTHING`,
      [
        id,
        chat,
        seal(binding(id, chat), { details, actor, grant }),
        grant || details.practice ? 'pending' : 'skipped',
      ],
    );
    if (result.rowCount) return id;
  } catch {
    await c.query('ROLLBACK TO SAVEPOINT booking_receipt');
    console.warn('Hugo confirmation queue unavailable');
  } finally {
    await c.query('RELEASE SAVEPOINT booking_receipt');
  }
}

async function claim(c: PoolClient, id: string, image: Buffer) {
  const {
    rows: [r],
  } = await c.query<Row>(
    `SELECT * FROM bot_booking_receipts WHERE id=$1 AND (photo='pending' OR mail='pending')
      AND created_at>clock_timestamp()-interval '5 minutes' FOR UPDATE SKIP LOCKED`,
    [id],
  );
  if (!r) return;
  const { details, actor, grant } = open<Job>(binding(id, r.chat_id), r.payload);
  const o = channelOwner(await workerOwner(c), r.chat_id);
  const {
    rows: [t],
  } = await c.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR SHARE', [r.chat_id]);
  const skip = async () => {
    await c.query(
      `UPDATE bot_booking_receipts SET
      photo=CASE WHEN photo='pending' THEN 'skipped' ELSE photo END,
      mail=CASE WHEN mail='pending' THEN 'skipped' ELSE mail END WHERE id=$1`,
      [id],
    );
  };
  if (
    !active() ||
    !t ||
    !allowed(o, t) ||
    o.interrupted ||
    t.is_group ||
    !isMetaChat(t.id) ||
    t.started_at > r.created_at ||
    (details.practice && !testAllowed(t.id, details))
  )
    return skip();
  if ((await c.query(pendingFor('$1') + ' LIMIT 1', [t.id])).rowCount) return;
  const peer = await metaRecipient(c, o, t);
  if (mac('reservation-actor', peer.id) !== actor) return skip();
  const file = r.photo === 'pending' ? token() : undefined;
  const dest = r.mail === 'pending' && grant ? await destination(c, actor) : undefined;
  const to =
    dest && dest.grant === grant && (await reserveReceiptMail(c, dest.to, 'receipt')) ? dest.to : undefined;
  const email = r.mail === 'pending' && (!!to || details.practice);
  // Commit claims before either HTTP call. A crash after dispatch is ambiguous.
  // Never retry it or return to the merchant to reconstruct a receipt.
  await c.query(
    `UPDATE bot_booking_receipts SET
    photo=CASE WHEN photo='pending' THEN 'sending' ELSE photo END,
    mail=CASE WHEN mail='pending' THEN $2 ELSE mail END,
    image_key=coalesce($3,image_key),image=coalesce($4,image),
    image_until=CASE WHEN $3 IS NULL THEN image_until ELSE clock_timestamp()+interval '5 minutes' END WHERE id=$1`,
    [
      id,
      email ? 'sending' : 'skipped',
      file ? mac('receipt-view', file) : null,
      file ? seal('photo:' + id, image.toString('base64')) : null,
    ],
  );
  return { details, peer, o, file, email, to };
}

async function dispatch(id: string) {
  const {
    rows: [r],
  } = await db().query<Row>(
    `SELECT payload,chat_id FROM bot_booking_receipts WHERE id=$1 AND (photo='pending' OR mail='pending')
      AND created_at>clock_timestamp()-interval '5 minutes'`,
    [id],
  );
  if (!r) return;
  const { details } = open<Job>(binding(id, r.chat_id), r.payload);
  const image = await confirmationImage(details);
  const task = await transaction((c) => claim(c, id, image));
  if (!task) return;
  const { peer, o, file, to, email } = task;
  const photo = async () => {
    if (!file) return;
    let state = 'unavailable';
    let messageId: string | undefined;
    try {
      const receipt = await graph(o).sendPhoto(
        peer.id,
        origin() + '/api/hugo-confirmation/' + file + '.png',
        peer.last,
      );
      messageId = receipt.id;
      state = 'sent';
    } catch (err) {
      // Only a pre-dispatch admission hold proves that no POST occurred.
      if (err instanceof MetaAdmissionHold) state = 'pending';
      else await recordGraphFailure(o, err);
    }
    // History can contain our image as a message with no text. Remember that
    // exact ID so it cannot become a missed input during a later cancellation.
    await db().query(
      `WITH result AS (
         UPDATE bot_booking_receipts SET photo=$2 WHERE id=$1 AND photo='sending' RETURNING chat_id
       )
       INSERT INTO message_marks(chat_id,message_id,digest)
       SELECT chat_id,$3::text,$4 FROM result WHERE $3::text IS NOT NULL ON CONFLICT DO NOTHING`,
      [id, state, messageId ?? null, mac('content', '')],
    );
    if (state === 'unavailable') console.warn('Hugo confirmation photo unavailable');
  };
  const mail = async () => {
    if (!email) return;
    const message = { ...receiptDescription(details), image, id };
    const sent = details.practice
      ? await sendPracticeMail(message)
      : !!to && (await sendReceiptMail({ ...message, to }));
    await db().query("UPDATE bot_booking_receipts SET mail=$2 WHERE id=$1 AND mail='sending'", [
      id,
      sent ? 'sent' : 'unavailable',
    ]);
    if (!sent) console.warn('Hugo confirmation email unavailable');
  };
  const results = await Promise.allSettled([photo(), mail()]);
  if (results.some((result) => result.status === 'rejected'))
    console.warn('Hugo confirmation outcome unknown');
}

export async function deliverConfirmation(id: string) {
  if (active()) await dispatch(id).catch(() => console.warn('Hugo confirmation worker unavailable'));
}
export async function recoverConfirmations() {
  if (!active()) return;
  const { rows } = await db().query<{ id: string }>(`SELECT id FROM bot_booking_receipts
    WHERE (photo='pending' OR mail='pending') AND created_at BETWEEN now()-interval '5 minutes' AND now()-interval '10 seconds'
    ORDER BY created_at LIMIT 8`);
  await Promise.all(rows.map((r) => deliverConfirmation(r.id)));
}
