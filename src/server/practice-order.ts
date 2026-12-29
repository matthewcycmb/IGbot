import { acceptsBooking } from './salon-language';
import type { PoolClient } from 'pg';
import { checkZincSandbox, runZincSandbox, zincRequest } from './zinc-sandbox';
import { linksEnabled } from './linked-checkout';
import { enforcementActive } from './enforcement';
import { reserveBudget } from './db';
import { mac } from './config';

export type TestOrder = {
  kind: 'test-order';
  product: NonNullable<ReturnType<typeof zincRequest>>;
  question?: string;
  delivery?: { prompt: { id: string; text: string }; approval: string };
};
export function allowedTestChat(chat: string) {
  return linksEnabled() && /^meta:[\w-]{43}$/.test(chat) && process.env.HUGO_CHECKOUT_TEST_CHAT === chat;
}
export function canTestOrder(chat: string) {
  return (
    allowedTestChat(chat) && /^zn_test_[A-Za-z0-9_-]{16,200}$/.test(process.env.HUGO_ZINC_SANDBOX_KEY ?? '')
  );
}
export function beginTestOrder(text: string, chat: string) {
  const product = zincRequest(text);
  if (!product || !canTestOrder(chat)) return;
  const question =
    'Run a Zinc sandbox checkout for one ' +
    product +
    ' item with a $25 USD cap and fictional shipping details? No charge or delivery.';
  return { text: question, draft: { kind: 'test-order' as const, product, question } };
}
export function approveTestOrder(
  d: TestOrder,
  text: string,
  source: string,
  last: { id: string; text: string },
) {
  if (!d.question || d.question !== last.text || !acceptsBooking(text))
    return { text: 'Stopped the test. No order submitted.' };
  d.delivery = { approval: source, prompt: { id: last.id, text: last.text } };
  delete d.question;
  return { text: 'I couldn’t verify a sandbox receipt. No real purchase.', draft: d };
}
export async function finishTestOrder(
  d: TestOrder,
  id: string,
  actor: string,
  chat: string,
  current: () => Promise<boolean>,
  run = runZincSandbox,
) {
  const active = async () => canTestOrder(chat) && (await current()) && !(await enforcementActive());
  let claimed = false;
  const result = await run(d.product, id, async () => {
    if (claimed || !d.delivery || !(await active())) return false;
    // Count the test under a separate opaque namespace. This path never
    // handles a product, address or payment instrument from someone's DM.
    claimed = await reserveBudget('browser', async (c) => {
      const key = mac('test-actor', actor);
      const result = await c.query(
        `INSERT INTO bot_booking_attempts(action_id,phase,actor_key,chat_key,source_key)
         SELECT $1,'request',$2,$3,$4 WHERE
           (SELECT count(*) FROM bot_booking_attempts WHERE actor_key=$2 AND attempted_at>now()-interval '1 hour')<4
           ON CONFLICT DO NOTHING`,
        [id, key, mac('test-chat', chat), 'sandbox:' + mac('test-order', JSON.stringify([id, d.product]))],
      );
      return result.rowCount === 1;
    });
    return claimed && (await active());
  });
  return orderMessage(claimed ? result : { status: 'stopped' });
}
export async function latestTestOrder(c: PoolClient, actor: string, chat: string) {
  if (!canTestOrder(chat)) return;
  const row = (
    await c.query<{ action_id: string; source_key: string }>(
      `SELECT action_id,source_key FROM bot_booking_attempts WHERE phase='request' AND actor_key=$1 AND chat_key=$2 AND attempted_at>now()-interval '24 hours' ORDER BY attempted_at DESC LIMIT 1`,
      [mac('test-actor', actor), mac('test-chat', chat)],
    )
  ).rows[0];
  if (!row) return;
  const id = row.action_id;
  // The original pilot claim predated product-scoped correlation. Only
  // reconcile that claim against the successful sandbox product.
  if (row.source_key === mac('test-order', id)) return { id, product: 'test-success' as const };
  for (const product of [
    'test-success',
    'test-price-exceeded',
    'test-out-of-stock',
    'test-invalid-address',
  ] as const) {
    const digest = mac('test-order', JSON.stringify([id, product]));
    if (row.source_key === 'sandbox:' + digest || row.source_key === digest) return { id, product };
  }
}
export async function checkTestOrder(
  order: NonNullable<Awaited<ReturnType<typeof latestTestOrder>>>,
  chat: string,
  check = checkZincSandbox,
) {
  if (!canTestOrder(chat) || (await enforcementActive())) return 'I can’t check that test order right now.';
  return orderMessage(await check(order.id, order.product));
}
function orderMessage(result: Awaited<ReturnType<typeof runZincSandbox>>) {
  if (result.status === 'pending')
    return 'Zinc is still processing the test order. Send “hugo check test order” to check it. No real purchase.';
  if (result.status === 'verified' && result.reference?.startsWith('ZN-'))
    return (
      'Zinc verified the test order. Receipt ' +
      result.reference.slice(0, 11) +
      '. No real purchase, charge or shipment.'
    );
  if (result.status === 'failed') {
    const message =
      result.reason === 'max_price_exceeded'
        ? 'over the price cap'
        : result.reason === 'out_of_stock'
          ? 'out of stock'
          : result.reason === 'invalid_address'
            ? 'invalid address'
            : 'rejected';
    return 'The sandbox order failed (' + message + '). No real purchase.';
  }
  return 'I couldn’t verify the test receipt. Send “hugo check test order” to check again. No real purchase.';
}
