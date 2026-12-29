import type { PoolClient } from 'pg';
import { mac, open, origin, scope, seal, token } from './config';
import { allowed, db, transaction, workerOwner, type Thread } from './db';
import { channelOwner, isMetaChat, metaMode } from './meta-config';
import { metaRecipient } from './meta-routing';
import { graph, recordGraphFailure, MetaAdmissionHold } from './meta-transport';
import { pendingFor } from './reconcile';
import { allowedTestChat } from './practice-order';
import { receiptInvite } from './meta-client';
import { createSetupInvite, setupEnabled, readPreferences, verifiedReceiptEmail } from './personal-setup';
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
      AND coalesce(mail_released_at,created_at)>clock_timestamp()-interval '5 minutes' FOR UPDATE SKIP LOCKED`,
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
  return { peer, o, file, email, to, invite: !details.practice && !grant && r.mail === 'skipped' };
}

// The booking response and image always go first. A first-time customer can
// verify their email afterwards without submitting a new booking or asking for
// a link. A claimed/paired setup page must never be replaced under their feet.
async function offerReceipt(id: string) {
  if (!active() || !setupEnabled() || !receiptEmailAvailable()) return;
  const offer = await transaction(async (c) => {
    const {
      rows: [job],
    } = await c.query<Row>(
      `SELECT * FROM bot_booking_receipts WHERE id=$1 AND invite_pending
        AND created_at>clock_timestamp()-interval '5 minutes' FOR UPDATE SKIP LOCKED`,
      [id],
    );
    if (!job) return;
    const chat = job.chat_id;
    // A newer webhook may be an opt-out. Leave this job for the next pass.
    if ((await c.query(pendingFor('$1') + ' LIMIT 1', [chat])).rowCount) return;
    await c.query('UPDATE bot_booking_receipts SET invite_pending=false WHERE id=$1', [id]);
    if (job.photo !== 'sent' || job.mail !== 'skipped' || !isMetaChat(chat)) return;
    const { actor, details, grant } = open<Job>(binding(id, chat), job.payload);
    if (details.practice || grant) return;
    const o = channelOwner(await workerOwner(c), chat);
    const {
      rows: [t],
    } = await c.query<Thread>('SELECT * FROM threads WHERE id=$1 AND NOT receipt_setup_offered FOR UPDATE', [
      chat,
    ]);
    if (!t || t.is_group || !allowed(o, t) || o.interrupted || job.created_at < t.started_at) return;
    const peer = await metaRecipient(c, o, t);
    if (mac('reservation-actor', peer.id) !== actor || (await destination(c, actor))) return;
    await c.query('UPDATE threads SET receipt_setup_offered=true WHERE id=$1', [chat]);
    const current = await c.query(
      `UPDATE bot_setup_sessions SET receipt_id=$3
       WHERE actor_key=$1 AND chat_id=$2 AND browser_key IS NOT NULL AND attempts<5
       AND expires_at>clock_timestamp()`,
      [actor, chat, id],
    );
    const link = current.rowCount ? undefined : await createSetupInvite(c, chat, actor, id);
    return { o, peer, link, chat };
  });
  if (!offer) return;
  const { peer, o, link, chat } = offer;
  try {
    // Instagram Web does not render button templates. Use a private one-use
    // link on both surfaces. Keep the token out of chat memory and logs.
    const text = link
      ? receiptInvite
      : 'Want this receipt by email too? Finish verifying your email on the setup page you already opened.';
    const result = await graph(o).send(peer.id, text, undefined, peer.last, link, !!link);
    await db().query(
      `INSERT INTO message_marks(chat_id,message_id,digest)
      VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [chat, result.id, mac('content', text)],
    );
  } catch (err) {
    if (err instanceof MetaAdmissionHold) {
      // The transport guarantees no HTTP request was sent. Never retry an
      // ambiguous send or undo a concurrent opt-out or session dismissal.
      await transaction(async (c) => {
        const { rowCount } = await c.query(
          `UPDATE threads SET receipt_setup_offered=false WHERE id=$1 AND EXISTS
           (SELECT 1 FROM bot_setup_sessions WHERE chat_id=$1 AND receipt_id=$2)`,
          [chat, id],
        );
        if (rowCount)
          await c.query(
            "UPDATE bot_booking_receipts SET invite_pending=true WHERE id=$1 AND mail='skipped'",
            [id],
          );
      });
      return;
    }
    await recordGraphFailure(offer.o, err);
    console.warn('Hugo receipt invitation unavailable');
  }
}

// The session references a single receipt, never a list of past purchases.
// The private browser must pair to the same chat and verify the actual email.
const offeredReceipt = `FROM bot_setup_sessions s JOIN bot_booking_receipts r
    ON r.id=s.receipt_id AND r.chat_id=s.chat_id WHERE s.browser_key=$1
    AND s.expires_at>clock_timestamp() AND r.created_at>clock_timestamp()-interval '30 minutes'
    AND r.mail='skipped' AND r.photo='sent'`;

export async function hasReceiptOffer(c: PoolClient, key: string) {
  return !!(await c.query('SELECT 1 ' + offeredReceipt, [key])).rowCount;
}

export async function releaseReceipt(c: PoolClient, key: string, actor: string) {
  const {
    rows: [r],
  } = await c.query<Row>(
    'SELECT r.* ' + offeredReceipt + ' AND s.verified AND s.actor_key=$2 FOR UPDATE OF r',
    [key, actor],
  );
  if (!r) return;
  const data = open<Job>(binding(r.id, r.chat_id), r.payload);
  if (data.actor !== actor || data.grant || data.details.practice) return;
  const dest = await destination(c, actor);
  if (!dest) return;
  await c.query(
    `UPDATE bot_booking_receipts SET mail='pending',mail_released_at=clock_timestamp(),payload=$2
    WHERE id=$1`,
    [r.id, seal(binding(r.id, r.chat_id), { ...data, grant: dest.grant })],
  );
  await c.query('UPDATE bot_setup_sessions SET receipt_id=NULL WHERE browser_key=$1', [key]);
  return r.id;
}

async function dispatch(id: string) {
  const {
    rows: [r],
  } = await db().query<Row>(
    `SELECT payload,chat_id FROM bot_booking_receipts WHERE id=$1 AND (photo='pending' OR mail='pending')
      AND coalesce(mail_released_at,created_at)>clock_timestamp()-interval '5 minutes'`,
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
         UPDATE bot_booking_receipts SET photo=$2,invite_pending=$5 WHERE id=$1 AND photo='sending' RETURNING chat_id
       )
       INSERT INTO message_marks(chat_id,message_id,digest)
       SELECT chat_id,$3::text,$4 FROM result WHERE $3::text IS NOT NULL ON CONFLICT DO NOTHING`,
      [id, state, messageId ?? null, mac('content', ''), state === 'sent' && task.invite],
    );
    if (state === 'unavailable') console.warn('Hugo confirmation photo unavailable');
    if (state === 'sent' && task.invite) await offerReceipt(id);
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
    WHERE (photo='pending' OR mail='pending') AND coalesce(mail_released_at,created_at) BETWEEN now()-interval '5 minutes' AND now()-interval '10 seconds'
    ORDER BY created_at LIMIT 8`);
  const pending = await db().query<{ id: string }>(`SELECT id FROM bot_booking_receipts
    WHERE invite_pending AND created_at BETWEEN now()-interval '5 minutes' AND now()-interval '10 seconds'
    ORDER BY created_at LIMIT 8`);
  await Promise.all([
    ...rows.map((r) => deliverConfirmation(r.id)),
    ...pending.rows.map((r) =>
      offerReceipt(r.id).catch(() => console.warn('Hugo receipt invitation unavailable')),
    ),
  ]);
}
