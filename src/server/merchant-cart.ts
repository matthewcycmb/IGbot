import type { PoolClient } from 'pg';
import { z } from 'zod';
import { origin, mac, token, open, seal } from './config';
import { isMetaChat, metaMode } from './meta-config';
import { linksEnabled } from './hugo-capabilities';
import { publicHost } from './computer-request';
import { privateDetails } from './action-intent';
import { suspicious } from './hugo-safety';
import { calendarCooldown } from './public-calendar-guard';
import { storefrontJson } from './public-document';
import { prepareProduct, type ProductRequest, type VerifiedProduct } from './storefront-checkout';
import { transaction } from './db';

// The merchant must advertise Shopify cart support. Only its published
// Shopify tenant may receive the fixed, anonymous Storefront operation.
const version = z.string().regex(/^20\d\d-\d\d-\d\d$/);
const profile = z.object({
  ucp: z.object({
    version,
    services: z.object({
      'dev.ucp.shopping': z.array(
        z.object({ version, transport: z.string(), endpoint: z.string().optional() }),
      ),
    }),
    capabilities: z.object({ 'dev.ucp.shopping.cart': z.array(z.object({ version, spec: z.string() })) }),
  }),
});
export function shopTenant(info: unknown) {
  const data = profile.safeParse(info).data?.ucp;
  if (
    !data ||
    !data.capabilities['dev.ucp.shopping.cart'].some(
      (c) =>
        c.version === data.version &&
        c.spec === 'https://ucp.dev/' + data.version + '/specification/shopping/cart/',
    )
  )
    return;
  const services = data.services['dev.ucp.shopping'].filter(
    (s) => s.transport === 'mcp' && s.version === data.version,
  );
  if (services.length !== 1) return;
  const match = /^https:\/\/([a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.myshopify\.com)\/api\/ucp\/mcp$/.exec(
    services[0].endpoint ?? '',
  );
  return match?.[1];
}
const create = `mutation HugoCart($lines: [CartLineInput!]!) {
 cartCreate(input:{lines:$lines}) {
   cart { checkoutUrl totalQuantity lines(first:2) {nodes {quantity merchandise {...on ProductVariant {id availableForSale product {handle}}}}} cost {subtotalAmount {amount currencyCode}}}
   userErrors {code} warnings {code}
 }
}`;
const find = `query HugoFind($term: String!) {
 products(first:10,query:$term) {nodes {handle title availableForSale}}
}`;
const preflight = `query HugoItem($handle:String!){
 shop {primaryDomain {host}}
 product(handle:$handle){title availableForSale variants(first:2){nodes{id availableForSale}}}
}`;
async function request(
  tenant: string,
  query: typeof create | typeof find | typeof preflight,
  variables: object,
) {
  if (await calendarCooldown.blocked(tenant)) return;
  const response = await fetch('https://' + tenant + '/api/2026-10/graphql.json', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Hugo/1.0' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(4500),
  });
  if (response.status === 429)
    await calendarCooldown.limit(tenant, response.headers.get('retry-after') ?? undefined);
  if (response.status !== 200 || !/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
    return;
  const reader = response.body?.getReader();
  if (!reader) return;
  const bytes: Uint8Array[] = [];
  let left = 128 * 1024;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((left -= value.byteLength) < 0) {
      await reader.cancel();
      return;
    }
    bytes.push(value);
  }
  const { data, errors } = JSON.parse(Buffer.concat(bytes).toString('utf8'));
  if (!errors) return data;
}
const result = z.object({
  cartCreate: z.object({
    warnings: z.array(z.never()),
    userErrors: z.array(z.never()),
    cart: z.object({
      checkoutUrl: z.string().max(1500),
      totalQuantity: z.int().positive(),
      lines: z.object({
        nodes: z.tuple([
          z.object({
            quantity: z.int().positive(),
            merchandise: z.object({
              id: z.string(),
              availableForSale: z.literal(true),
              product: z.object({ handle: z.string() }),
            }),
          }),
        ]),
      }),
      cost: z.object({
        subtotalAmount: z.object({
          amount: z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/),
          currencyCode: z.enum(['CAD', 'USD']),
        }),
      }),
    }),
  }),
});
// Never share a merchant session with the model, chat history or a link crawler.
function safeCheckout(raw: string, host: string) {
  const u = URL.parse(raw);
  return (
    !!u &&
    u.href === raw &&
    u.origin === 'https://' + host &&
    !u.username &&
    !u.password &&
    !u.hash &&
    /^\/cart\/c\/[A-Za-z0-9_-]{8,512}$/.test(u.pathname) &&
    /^\?key=[A-Za-z0-9_-]{8,256}$/.test(u.search)
  );
}
export function verifiedCart(item: VerifiedProduct, data: unknown) {
  const cart = result.safeParse(data).data?.cartCreate.cart;
  if (!cart || !safeCheckout(cart.checkoutUrl, item.page.hostname) || cart.totalQuantity !== item.quantity)
    return;
  const [line] = cart.lines.nodes;
  if (
    line.quantity !== item.quantity ||
    line.merchandise.id !== 'gid://shopify/ProductVariant/' + item.variant ||
    '/products/' + line.merchandise.product.handle !== item.page.pathname
  )
    return;
  const money = cart.cost.subtotalAmount;
  if (!(Number(money.amount) > 0)) return;
  return { total: '$' + Number(money.amount).toFixed(2) + ' ' + money.currencyCode, url: cart.checkoutUrl };
}
const enabled = () =>
  metaMode() === 'active' &&
  linksEnabled() &&
  process.env.HUGO_GUEST_CARTS !== '0' &&
  /^https:\/\/[a-z0-9.-]+$/.test(origin());
type Transfer = { url: string; host: string; chat: string; source: string; peer: string };
export type CartReply = { text: string; handoff?: Pick<Transfer, 'url' | 'host'> };
export async function fillCart(order: ProductRequest): Promise<CartReply> {
  let handoff: CartReply['handoff'];
  const text = await prepareProduct(order, async (item) => {
    const tenant = shopTenant(item.profile);
    if (!tenant || !enabled()) return;
    // Verify the tenant owns this shop before creating even an anonymous cart.
    // Both a pasted storefront URL and its published profile are untrusted.
    const id = 'gid://shopify/ProductVariant/' + item.variant;
    const check = await request(tenant, preflight, {
      handle: item.page.pathname.slice('/products/'.length),
    }).catch(() => undefined);
    const sku = check?.product?.variants?.nodes;
    if (
      (order.expected && tenant !== order.expected.tenant) ||
      check?.shop?.primaryDomain?.host !== item.page.hostname ||
      check?.product?.availableForSale !== true ||
      (order.expected && order.expected.title !== check?.product?.title) ||
      !Array.isArray(sku) ||
      sku.length !== 1 ||
      sku[0]?.id !== id ||
      sku[0]?.availableForSale !== true
    )
      return 'I couldn’t verify that item with the store. Nothing ordered.';
    const data = await request(tenant, create, {
      lines: [{ merchandiseId: id, quantity: item.quantity }],
    }).catch(() => undefined);
    const cart = verifiedCart(item, data);
    // No retries or alternate submission on an ambiguous response.
    if (!cart)
      return (
        'I couldn’t verify the full cart at ' + item.page.hostname + '. Nothing ordered.\n' + item.page.href
      );
    handoff = { url: cart.url, host: item.page.hostname };
    return `I added ${item.quantity} × ${item.title} to a cart at ${item.page.hostname}. Subtotal ${cart.total}. Review and pay within 30 min 👇`;
  });
  return { text, handoff };
}
export async function shareCart(c: PoolClient, chat: string, source: string, peer: string, reply: CartReply) {
  if (!reply.handoff) return reply.text;
  if (!enabled() || !isMetaChat(chat)) return 'I stopped the checkout. Nothing ordered.';
  const value = token(),
    key = mac('storefront-cart', value);
  const data: Transfer = { ...reply.handoff, chat, source, peer };
  await c.query(
    "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES($1,$2,now()+interval '30 minutes')",
    [key, seal('cart:' + key, data)],
  );
  return reply.text + '\n' + origin() + '/cart#' + value;
}
export async function redeemCart(value: string) {
  if (!enabled() || !/^[\w-]{43}$/.test(value)) return;
  const key = mac('storefront-cart', value);
  return transaction(async (c) => {
    const {
      rows: [row],
    } = await c.query(
      'DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() RETURNING payload',
      [key],
    );
    if (!row) return;
    const data = open<Transfer>('cart:' + key, row.payload);
    if (!isMetaChat(data.chat) || !safeCheckout(data.url, data.host)) return;
    const eligible = await c.query(
      `SELECT 1 FROM threads t JOIN organizer o ON o.singleton
    JOIN message_marks m ON m.chat_id=t.id AND m.message_id=$2 AND m.digest IS NOT NULL
    JOIN deliveries d ON d.chat_id=t.id AND d.plan_id=m.message_id AND d.kind='reply' AND d.status='sent'
    WHERE t.id=$1 AND t.direct_peer=$3 AND NOT t.is_group AND t.selected AND t.bot_approved AND t.meta_recipient IS NOT NULL
    AND NOT t.stopped AND NOT t.muted AND NOT t.support_paused AND t.started_at<=m.recorded_at
    AND NOT o.paused AND NOT o.all_chats AND o.bot_direct_since<=m.recorded_at AND o.meta_dm_since<=m.recorded_at
    AND NOT EXISTS(SELECT 1 FROM bot_enforcement) FOR SHARE OF t`,
      [data.chat, data.source, data.peer],
    );
    if (eligible.rowCount === 1) return data.url;
  });
}

// Name aliases resolve only the merchant. Inventory, identifiers, options
// and money always come from that shop during this request.
const shops: Record<string, string> = {
  'east van jam': 'eastvanjam.com',
  buttercrumbs: 'www.buttercrumbs.ca',
  'house of yee': 'houseofyee.ca',
  'kirin fine foods': 'kirinfinefoods.com',
  'lifestyle markets': 'lifestylemarkets.com',
  'meridian farm market': 'meridianfarmmarket.ca',
  'sahar bakery': 'saharbakery.ca',
  'sirene chocolate': 'sirenechocolate.com',
  "terry's unique hot sauce": 'terrysuniquehotsauce.ca',
  'tutti gourmet': 'shop.tuttigourmet.com',
  'giving gifts': 'www.givinggifts.ca',
  'make vancouver': 'www.makevancouver.com',
  'beta5 chocolates': 'shop.beta5chocolates.com',
  'the paper place': 'shop.thepaperplace.ca',
};
const simple = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replaceAll('’', "'")
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
type NamedProduct = { name: string; host: string; item: string; quantity: number };
export function namedProduct(text: string): NamedProduct | undefined {
  if (text.length > 160 || suspicious(text) || privateDetails(text) || /[\p{Cc}\p{Cf}]/u.test(text)) return;
  const order =
    /^(?:hey )?(?:hugo[, ]+)?(?:(?:can|could|would) (?:you|u) )?(?:please )?(?:buy|order|grab|get|purchase) (?:(?:me|us) )?(?:([1-9]|1\d|20|one|two|three|four|five|six|a|an) )?([\p{L}\d][\p{L}\d '(),&-]{1,76}) from ([a-z0-9 '.-]{2,52}?)(?: please)?[.!?]?$/u.exec(
      text.toLowerCase().replaceAll('’', "'").trim().replace(/ +/g, ' '),
    );
  if (!order) return;
  const [, , item, name] = order;
  const qty = order[1] ?? '1';
  const quantity =
    Number(qty) || Math.max(1, ['', 'one', 'two', 'three', 'four', 'five', 'six'].indexOf(qty));
  if (
    /^\d|\d{4}|\b(?:send|to|call|code|password|card number|token|address|my|our|ordered|from|id|except|without|before|after|tomorrow|later|pickup|delivery|cancel|stop|not|no|or|plus|instead|with|extra|under|another|gift card|alcohol|cannabis|tobacco|nicotine|vape|prescription)\b/i.test(
      item,
    )
  )
    return;
  const shop = Object.entries(shops).find(
    ([label, domain]) => name === label || name === domain || name === domain.replace(/^www\./, ''),
  );
  if (!shop || !publicHost(shop[1])) return;
  return { name: shop[0], host: shop[1], item, quantity };
}
const listing = z.object({
  products: z.object({
    nodes: z
      .array(
        z.object({
          handle: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,119}$/),
          title: z.string().max(180),
          availableForSale: z.boolean(),
        }),
      )
      .max(10),
  }),
});
export async function locateItem(order: NamedProduct): Promise<ProductRequest | undefined> {
  if (!enabled() || shops[order.name] !== order.host || (await calendarCooldown.blocked(order.host))) return;
  const info = await storefrontJson(
    new URL('https://' + order.host + '/.well-known/ucp'),
    AbortSignal.timeout(3800),
    (d) => calendarCooldown.limit(order.host, d),
  );
  const tenant = shopTenant(info);
  if (!tenant) return;
  const term = simple(order.item);
  if (!term) return;
  const raw = await request(tenant, find, { term });
  const results = listing.safeParse(raw).data?.products.nodes ?? [];
  // No partial matches, substitutions or guessing between options.
  const matches = results.filter((x) => simple(x.title) === term);
  if (matches.length !== 1 || !matches[0].availableForSale) return;
  return {
    href: 'https://' + order.host + '/products/' + matches[0].handle,
    quantity: order.quantity,
    expected: { title: matches[0].title, tenant },
  };
}
