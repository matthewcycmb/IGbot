import { createHmac } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { equal, mac, open, seal, token } from './config';
import { transaction, type Owner } from './db';
import { channelOwner, isMetaChat, metaMode, metaReady } from './meta-config';
import { linksEnabled } from './hugo-capabilities';

// Each reviewed SKU is a fixed, tax-inclusive bundle, sold by the restaurant.
// Nothing in a DM, model output or web page can supply a payment destination.
const label = z.string().regex(/^[\p{L}\d][\p{L}\d '&’()-]{1,62}$/u);
const offerSchema = z.strictObject({
  item: label,
  quantity: z.number().int().min(1).max(20),
  totalCents: z.number().int().positive().max(100000),
  currency: z.enum(['CAD', 'USD']),
  estimateMinutes: z.number().int().min(1).max(180).optional(),
  url: z.string().regex(/^https:\/\/buy\.stripe\.com\/[a-zA-Z0-9]{8,128}$/),
  paymentLinkId: z.string().regex(/^plink_[a-zA-Z0-9]{8,128}$/),
});
const merchants = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
      name: label,
      timeZone: z.string().refine((s) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: s });
          return true;
        } catch {
          return false;
        }
      }),
      stripeSecret: z.string().regex(/^whsec_[a-zA-Z0-9]{24,128}$/),
      receiptSecret: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{32,128}$/)
        .optional(),
      offers: z.array(offerSchema).min(1).max(100),
    }),
  )
  .max(50);
type Merchant = z.infer<typeof merchants>[number];
type Offer = z.infer<typeof offerSchema>;
type Quote = { shop: Merchant; offer: Offer };
const normalize = (s: string) => s.toLowerCase().replaceAll('’', "'").replace(/ +/g, ' ').trim();
function catalog(): Merchant[] {
  const raw = process.env.HUGO_HOSTED_PICKUP;
  if (!raw || !linksEnabled() || metaMode() !== 'active' || process.env.HUGO_WEB_AGENT !== '1') return [];
  try {
    const list = merchants.parse(JSON.parse(raw));
    const offers = list.flatMap((s) => s.offers);
    const unique = (v: string[]) => v.length === new Set(v).size;
    if (
      !unique(list.map((s) => s.id)) ||
      !unique(list.map((s) => normalize(s.name))) ||
      !unique(list.flatMap((s) => [s.stripeSecret, ...(s.receiptSecret ? [s.receiptSecret] : [])])) ||
      !unique(offers.map((o) => o.url)) ||
      !unique(offers.map((o) => o.paymentLinkId))
    )
      return [];
    return list;
  } catch {
    return [];
  }
}

export function pickupQuote(text: string): Quote | undefined {
  if (text.length > 220 || /[\r\n]/.test(text)) return;
  const match =
    /^(?:hey )?(?:hugo[, ]+)?(?:(?:can|could) (?:u|you) )?(?:please )?(?:order|get|grab) (?:me )?([1-9]|1[0-9]|20|a|one|two|three|four) (.+?) (?:from|at) (.+?)(?: for pickup)?(?: please)?[.!?]?$/.exec(
      normalize(text),
    );
  if (!match) return;
  const count =
    Number(match[1]) || ['', 'one', 'two', 'three', 'four'].indexOf(match[1] === 'a' ? 'one' : match[1]);
  const shop = catalog().find((s) => normalize(s.name) === match[3]);
  const matches = shop?.offers.filter((o) => o.quantity === count && normalize(o.item) === match[2]);
  if (shop && matches?.length === 1) return { shop, offer: matches[0] };
}
const price = (o: Offer) => '$' + (o.totalCents / 100).toFixed(2) + ' ' + o.currency;
const fingerprint = ({ shop, offer }: Quote) =>
  mac('hosted-offer', JSON.stringify([shop.id, shop.name, shop.timeZone, offer]));
type Handoff = {
  chat: string;
  source: string;
  peer: string;
  binding: string;
  created: number;
  paid?: string;
  accepted?: { session: string; ready: number };
};
// Revalidate before delivery so removing a merchant also revokes queued links.
export async function currentPickup(c: PoolClient, chat: string, source: string, url: string) {
  const ref = URL.parse(url)?.searchParams.get('client_reference_id');
  if (!ref) return false;
  const key = mac('hosted-reference', ref);
  const row = (
    await c.query(
      'SELECT payload FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp()',
      [key],
    )
  ).rows[0];
  if (!row) return false;
  const state = open<Handoff>('hosted:' + key, row.payload);
  return (
    !state.paid &&
    state.chat === chat &&
    state.source === source &&
    catalog().some((shop) =>
      shop.offers.some(
        (offer) =>
          url === offer.url + '?client_reference_id=' + ref && fingerprint({ shop, offer }) === state.binding,
      ),
    )
  );
}

export async function preparePickup(c: PoolClient, chat: string, source: string, peer: string, quote: Quote) {
  const { shop, offer } = quote;
  const ref = token();
  const key = mac('hosted-reference', ref);
  const state: Handoff = { chat, source, peer, binding: fingerprint(quote), created: Date.now() };
  await c.query(
    "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES($1,$2,now()+interval '2 hours')",
    [key, seal('hosted:' + key, state)],
  );
  const estimate = offer.estimateMinutes
    ? ' Pickup in about ' + offer.estimateMinutes + ' mins after payment.'
    : '';
  return {
    text: `Gotcha, ${offer.quantity} ${offer.item} from ${shop.name}. ${price(offer)} total.${estimate} Review and pay on their checkout. Use Apple Pay if it’s offered. 👇`,
    payUrl: offer.url + '?client_reference_id=' + ref,
    omitQuote: true as const,
  };
}

// A Stripe payment is independent of fulfillment. Only a second signed
// merchant receipt for the same checkout session can establish acceptance.
const reference = z.string().regex(/^[\w-]{43}$/);
const sessionId = z.string().regex(/^cs_live_[a-zA-Z0-9]{8,180}$/);
const paid = z.object({
  type: z.enum(['checkout.session.completed', 'checkout.session.async_payment_succeeded']),
  livemode: z.literal(true),
  data: z.object({
    object: z.object({
      object: z.literal('checkout.session'),
      livemode: z.literal(true),
      id: sessionId,
      payment_status: z.literal('paid'),
      mode: z.literal('payment'),
      status: z.literal('complete'),
      payment_link: z.string(),
      client_reference_id: reference,
      amount_total: z.number().int(),
      currency: z.string(),
    }),
  }),
});
const accepted = z.strictObject({
  type: z.literal('order.accepted'),
  client_reference_id: reference,
  session_id: sessionId,
  payment_link: z.string(),
  ready_at: z.iso.datetime({ offset: true }),
});
export function verifyPickup(id: string, body: string, headers: Headers) {
  const shop = catalog().find((s) => s.id === id);
  const stripe = headers.get('stripe-signature');
  const receipt = headers.get('hugo-receipt-signature');
  const signature = stripe ?? receipt;
  const secret = stripe ? shop?.stripeSecret : shop?.receiptSecret;
  if (!secret || !shop || !signature || signature.length > 1500 || (stripe !== null && receipt !== null))
    return;
  const parts = signature.split(',').map((p) => p.trim());
  const times = parts.filter((p) => p.startsWith('t='));
  const time = times[0]?.slice(2);
  if (times.length !== 1 || !/^\d{10}$/.test(time) || Math.abs(Date.now() - Number(time) * 1000) > 300000)
    return;
  const expected = createHmac('sha256', secret)
    .update(time + '.' + body)
    .digest('hex');
  if (!parts.some((p) => /^v1=[0-9a-f]{64}$/.test(p) && equal(expected, p.slice(3)))) return;
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return;
  }
  const payment = stripe ? paid.safeParse(event).data?.data.object : undefined;
  const order = receipt ? accepted.safeParse(event).data : undefined;
  const payload = payment ?? order;
  if (!payload) return null;
  const offer = shop.offers.find((o) => o.paymentLinkId === payload.payment_link);
  if (
    !offer ||
    (payment &&
      (payment.amount_total !== offer.totalCents || payment.currency !== offer.currency.toLowerCase()))
  )
    return null;
  const session = payment?.id ?? order!.session_id;
  return {
    ref: payload.client_reference_id,
    session,
    quote: { shop, offer },
    ready: order ? Date.parse(order.ready_at) : undefined,
  };
}

export async function recordPickup(event: NonNullable<ReturnType<typeof verifyPickup>>) {
  const { ref, session, quote, ready } = event;
  const key = mac('hosted-reference', ref);
  const { shop, offer } = quote;
  await transaction(async (c) => {
    const row = (
      await c.query(
        'SELECT payload FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() FOR UPDATE',
        [key],
      )
    ).rows[0];
    if (!row) return;
    const state = open<Handoff>('hosted:' + key, row.payload);
    if (!isMetaChat(state.chat) || state.binding !== fingerprint(quote)) return;
    const sessionKey = mac('hosted-session', session);
    if (ready !== undefined) {
      if (
        (state.accepted && state.accepted.session === sessionKey) ||
        ready < state.created ||
        ready > Date.now() + 12 * 3600000 ||
        (state.paid && state.paid !== sessionKey)
      )
        return;
      state.accepted = { session: sessionKey, ready };
    } else {
      if (state.paid) return;
      state.paid = sessionKey;
      if (state.accepted?.session !== sessionKey) delete state.accepted;
    }
    const accepted = state.accepted?.session === state.paid && !!state.paid;
    if (!accepted && (!state.paid || shop.receiptSecret))
      await c.query('UPDATE bot_live_handoffs SET payload=$2 WHERE token_key=$1', [
        key,
        seal('hosted:' + key, state),
      ]);
    else await c.query('DELETE FROM bot_live_handoffs WHERE token_key=$1', [key]);
    if (!state.paid) return;
    const sending = await c.query(
      "SELECT 1 FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND status='sending'",
      [state.chat, state.source],
    );
    if (sending.rowCount) throw Error('Checkout delivery still pending');
    const account = (
      await c.query<Owner>(
        `SELECT o.* FROM threads t JOIN organizer o ON o.singleton
      JOIN message_marks m ON m.chat_id=t.id AND m.message_id=$2 AND m.digest IS NOT NULL
      JOIN deliveries d ON d.chat_id=t.id AND d.plan_id=m.message_id AND d.kind='reply' AND d.status='sent'
      WHERE t.id=$1 AND t.direct_peer=$3 AND NOT t.is_group AND t.selected AND t.bot_approved AND t.meta_recipient IS NOT NULL
      AND NOT t.stopped AND NOT t.muted AND NOT t.support_paused AND t.started_at<=m.recorded_at
      AND NOT o.paused AND NOT o.all_chats AND o.bot_direct_since<=m.recorded_at AND o.meta_dm_since<=m.recorded_at
      AND NOT EXISTS(SELECT 1 FROM bot_enforcement) FOR SHARE OF t`,
        [state.chat, state.source, state.peer],
      )
    ).rows[0];
    if (!account) {
      await c.query('DELETE FROM bot_live_handoffs WHERE token_key=$1', [key]);
      return;
    }
    if (!metaReady(account)) throw Error('Delivery temporarily unavailable');
    const channel = channelOwner(account, state.chat);
    if (!channel.active || channel.interrupted) return;
    const clock = accepted
      ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: shop.timeZone })
          .format(state.accepted!.ready)
          .replace(/\s/g, '')
          .toLowerCase()
      : '';
    const text = accepted
      ? `Order confirmed at ${shop.name}! Pickup at ${clock} local time 🐶`
      : `Payment received by ${shop.name} for ${price(offer)}. ${shop.receiptSecret ? 'Waiting for the restaurant to confirm pickup.' : 'Check their receipt for pickup details.'}`;
    const id = 'hosted:' + key + (accepted ? ':order' : ':paid');
    const reply = seal(state.chat, {
      quoteId: id,
      sourceAt: new Date().toISOString(),
      omitQuote: true,
      text,
    });
    // If both callbacks landed before dispatch, send just the final receipt.
    if (accepted)
      await c.query(
        "UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND status='pending'",
        [state.chat, 'hosted:' + key + ':paid'],
      );
    await c.query(
      "INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body) VALUES($1,$2,1,'reply',clock_timestamp(),$3) ON CONFLICT DO NOTHING",
      [state.chat, id, reply],
    );
  });
}
