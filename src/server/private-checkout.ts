import { randomUUID } from 'node:crypto';
import type { Message } from '../planner';
import {
  paymentSetup,
  paymentCandidate,
  readPaymentOffer,
  payWithBrowser,
  type PaymentOffer,
  type PaymentCard,
} from './browser-payment';
import { mac, open, origin, scope, seal, token } from './config';
import { controlDb, type Thread, type Owner } from './db';
import { isMetaChat, metaMode, metaReady, channelOwner } from './meta-config';
import { allowedTestChat } from './practice-order';
import { practicePaymentURL } from './practice-payment';
import { pendingFor } from './reconcile';
import { recordTaskReport } from './task-reports';
import { reserveBrowserJobs, browserLimitReply } from './computer-use';

const testQuestion =
  'Birch Bistro test menu. Veggie tacos are $6 CAD each. How many? Pick 1 to 4. No real order or charge.';
type Invitation = {
  chat: string;
  peer: string;
  actor: string;
  source: string;
  actionId: string;
  offer: PaymentOffer;
};
const money = (o: PaymentOffer) => '$' + (o.amountCents / 100).toFixed(2) + ' ' + o.currency;
const permitted = (chat: string, mode: PaymentOffer['mode']) =>
  scope() === 'bot' &&
  metaMode() === 'active' &&
  isMetaChat(chat) &&
  origin().startsWith('https://') &&
  (mode === 'live' || allowedTestChat(chat));

export function paymentRequest(m: Message, t: Thread, previous?: Message) {
  if (t.is_group || !t.direct_peer || m.senderId !== t.direct_peer || m.voiceKey) return;
  const text = m.text.trim();
  const test = /^hugo test takeout(?: ([1-4]) veggie tacos?)?[.!?]?$/i.exec(text);
  const follow =
    previous?.senderId === 'owner' &&
    previous.text === testQuestion &&
    (!m.replyTo || m.replyTo === previous.id) &&
    Date.parse(m.at) - Date.parse(previous.at) < 300000 &&
    /^([1-4])(?: veggie tacos?)?[.!]?$/i.exec(text);
  if (test || follow) {
    if (!permitted(t.id, 'sandbox') || paymentSetup()?.mode !== 'sandbox') return;
    const n = test?.[1] || (follow && follow[1]);
    return n ? { url: practicePaymentURL(Number(n)) } : { question: testQuestion };
  }
  const link = /^(?:hugo[, ]+)?pay(?: for)?(?: this(?: order| checkout)?)? (https:\/\/\S+)$/i.exec(text)?.[1];
  if (link && permitted(t.id, 'live') && paymentSetup()?.mode === 'live' && paymentCandidate(link))
    return { url: link };
}

export async function invitePayment(url: string, t: Thread, actor: string, source: string) {
  const offer = await readPaymentOffer(url);
  if (
    !offer ||
    !permitted(t.id, offer.mode) ||
    t.is_group ||
    !t.direct_peer ||
    !t.meta_recipient ||
    !t.selected ||
    !t.bot_approved ||
    t.stopped ||
    t.muted
  )
    return { text: 'I couldn’t verify that checkout. Nothing charged.', issue: 'payment' as const };
  const raw = token();
  const key = mac('payment-link', raw);
  const ticket: Invitation = {
    offer,
    actor,
    chat: t.id,
    peer: t.direct_peer,
    source,
    actionId: randomUUID(),
  };
  await controlDb().query(
    "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES ($1,$2,least(now()+interval '5 minutes',$3::timestamptz))",
    [key, seal('payment:' + key, ticket), offer.expiresAt],
  );
  return {
    text:
      (offer.mode === 'sandbox' ? 'Test only, no charge. ' : '') +
      offer.description +
      ' at ' +
      offer.merchant +
      ' comes to ' +
      money(offer) +
      '. Review it here within 5 min. Keep this link private.\n' +
      origin() +
      '/checkout#' +
      raw,
  };
}

// Cross-order and cross-thread duplicate protection, independent of the job
// transaction. A dropped connection after the claim cannot repeat the write.
export async function claimPayment(id: string, actor: string, chat: string, source: string) {
  const r = await controlDb().query(
    "INSERT INTO bot_booking_attempts(action_id,phase,actor_key,chat_key,source_key) VALUES ($1,'request',$2,$3,$4) ON CONFLICT DO NOTHING",
    [id, mac('payment-actor', actor), mac('payment-chat', chat), 'payment:' + mac('payment-order', source)],
  );
  return r.rowCount === 1;
}
async function current(i: Invitation) {
  if (
    !permitted(i.chat, i.offer.mode) ||
    !paymentCandidate(i.offer.url) ||
    Date.parse(i.offer.expiresAt) <= Date.now()
  )
    return false;
  const result = await controlDb().query<Owner>(
    `SELECT o.*
    FROM threads t JOIN organizer o ON o.singleton
    JOIN message_marks m ON m.chat_id=t.id AND m.message_id=$2 AND m.digest IS NOT NULL
    JOIN deliveries d ON d.chat_id=t.id AND d.plan_id=m.message_id AND d.kind='reply' AND d.status='sent'
    WHERE t.id=$1 AND NOT t.is_group AND t.direct_peer=$3 AND t.started_at<=m.recorded_at
      AND t.bot_approved AND t.selected AND NOT t.muted AND NOT t.stopped AND t.meta_recipient IS NOT NULL
      AND NOT o.paused AND NOT o.all_chats AND o.account_id IS NOT NULL
      AND o.bot_direct_since<=m.recorded_at AND o.meta_dm_key IS NOT NULL AND o.meta_dm_since<=m.recorded_at AND m.recorded_at>now()-interval '10 minutes'
      AND NOT EXISTS(SELECT 1 FROM bot_enforcement)
      AND NOT EXISTS(SELECT 1 FROM message_marks n WHERE n.chat_id=t.id AND n.recorded_at>=m.recorded_at AND n.message_id<>m.message_id AND n.message_id IS DISTINCT FROM d.provider_id)
      AND NOT EXISTS(${pendingFor('$1')}) LIMIT 1`,
    [i.chat, i.source, i.peer],
  );
  const owner = result.rows[0];
  if (!owner || !metaReady(owner)) return false;
  const channel = channelOwner(owner, i.chat);
  return channel.active && !channel.interrupted;
}

type Approval = { amountCents: number; currency: string; card: PaymentCard };
export async function privateCheckout(raw: string, approval?: Approval) {
  const config = paymentSetup();
  if (!config || !/^[\w-]{43}$/.test(raw)) return;
  const key = mac('payment-link', raw);
  const condition = ' FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp()';
  const row = (
    await controlDb().query<{ payload: Buffer; expires_at: Date }>(
      approval
        ? 'DELETE' + condition + ' RETURNING payload,expires_at'
        : 'SELECT payload,expires_at' + condition,
      [key],
    )
  ).rows[0];
  if (!row) return;
  const i = open<Invitation>('payment:' + key, row.payload);
  const o = i.offer;
  const active = () => (+row.expires_at > Date.now() ? current(i) : Promise.resolve(false));
  if (config.mode !== o.mode || !(await active())) return;
  if (!approval)
    return {
      ...config,
      merchant: o.merchant,
      description: o.description,
      amountCents: o.amountCents,
      currency: o.currency,
      total: money(o),
    };
  if (approval.currency !== o.currency || approval.amountCents !== o.amountCents) return;
  const t = { id: i.chat, is_group: false };
  if (!(await reserveBrowserJobs(t, i.actor, 1)))
    return { status: 'stopped', message: await browserLimitReply(t, i.actor) };
  const source = o.mode === 'sandbox' ? new URL(o.url).pathname : o.url;
  const result = await payWithBrowser(o, approval.card, {
    actionId: i.actionId,
    current: active,
    claim: () => claimPayment(i.actionId, i.actor, i.chat, source),
  });
  const ref =
    (result.status === 'uncertain' || result.status === 'failed') &&
    (await recordTaskReport('payment', t, i.actionId));
  const sandbox = o.mode === 'sandbox';
  const reply =
    result.status === 'verified'
      ? (sandbox ? 'Test receipt verified for ' : 'Payment confirmed for ') +
        money(o) +
        ' at ' +
        o.merchant +
        '. Receipt ' +
        result.reference +
        '.'
      : result.status === 'uncertain'
        ? 'I couldn’t verify the payment. Check with the merchant before trying again.'
        : 'I couldn’t finish this checkout. Check the order status before trying again.';
  const text =
    reply +
    (ref ? ' I reported this to the team. Ref ' + ref + '.' : '') +
    (sandbox ? ' No real order or charge.' : '');
  let queued = false;
  // The page still returns the verified receipt if a DM is paused or unavailable.
  // Never replay a payment to recover a delivery failure.
  try {
    if (await current(i)) {
      const id = 'checkout:' + i.actionId;
      const payload = seal(i.chat, {
        quoteId: id,
        sourceAt: new Date().toISOString(),
        omitQuote: true,
        text,
      });
      const saved = await controlDb().query(
        "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body) VALUES($1,$2,1,'reply',clock_timestamp(),$3) ON CONFLICT DO NOTHING",
        [i.chat, id, payload],
      );
      queued = saved.rowCount === 1;
    }
  } catch {
    await recordTaskReport('delivery', t, i.actionId);
  }
  return { ...result, queued, ...(ref && { report: ref }) };
}
