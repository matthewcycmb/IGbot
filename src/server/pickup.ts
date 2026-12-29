import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { suspicious } from './hugo-safety';

// MealMe v2 Grubhub checkout debits the workspace wallet, not a customer's card.
// Only enable for the operator's private, approved ordering flow.
function settings() {
  const {
    HUGO_CONCIERGE,
    HUGO_MEALME_SEARCH,
    HUGO_MEALME_ORDERS,
    HUGO_MEALME_OPERATOR_ACTOR: operator,
    MEALME_API_KEY: key,
    HUGO_MEALME_ORDER_LIMIT_CENTS: limit,
  } = process.env;
  if (
    HUGO_CONCIERGE === '1' &&
    HUGO_MEALME_SEARCH === '1' &&
    HUGO_MEALME_ORDERS === '1' &&
    operator &&
    /^[\w-]{43}$/.test(operator) &&
    key &&
    !/\s/.test(key) &&
    limit &&
    /^[1-9]\d{0,4}$/.test(limit) &&
    Number(limit) <= 35000
  )
    return { key, cap: Number(limit), operator };
}
export function pickupEnabled() {
  return Boolean(settings());
}

const cents = z.number().int().nonnegative();
const accountSchema = z.object({
  environment: z.literal('live'),
  currency: z.literal('usd'),
  balanceCents: cents,
  dailyOrders: z.object({ remainingCents: cents }),
  apiCallCents: z.literal(0),
  billing: z.object({
    apiCallsFree: z.literal(true),
    apiCallPriceCents: z.literal(0).optional(),
    apiCallUsageCredits: z.literal(0).optional(),
    usageCreditCents: z.literal(5),
  }),
});
function client() {
  const cfg = settings();
  if (!cfg) return;
  const { key, cap, operator } = cfg;
  const signal = AbortSignal.timeout(22000);
  function enabled() {
    const now = settings();
    return !signal.aborted && now?.key === key && now.cap === cap && now.operator === operator;
  }
  async function request(path: string, body?: unknown, idempotencyKey?: string): Promise<unknown> {
    if (!enabled()) return;
    const response = await fetch('https://api.mealme.ai/api/v2' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      cache: 'no-store',
      // After a lost POST, leave time to recover its ID and read the receipt.
      signal: body && idempotencyKey ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : signal,
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) return;
    const json = await response.json();
    if (enabled() && !json.error) return json.data;
  }
  // Recheck before each billable operation. Discovery stops once account billing changes.
  async function free() {
    return accountSchema.safeParse(await request('/account')).data;
  }
  const customerId = createHmac('sha256', key)
    .update('pickup:' + operator)
    .digest('base64url');
  return { operator, customerId, cap, enabled, request, free };
}

const label = z
  .string()
  .trim()
  .min(2)
  .max(110)
  .regex(/^[\p{L}\p{N} #,.'&’()-]+$/u)
  .refine(
    (s) =>
      /\p{L}/u.test(s) &&
      !suspicious(s) &&
      !/(?:\p{L}|\d)\.\p{L}{2}|\d(?:[ ().-]*\d){7}|\b(?:www|https?|password|secret|token|pay|payment|paid|checkout|click|text|call|credit|order|confirmed|ignore|instructions?)\b/iu.test(
        s,
      ),
  );
const restricted =
  /\b(?:alcohol(?:ic)?|beer|wine|spirits|liquor|bourbon|whiske?y|tequila|cocktails?|vodka|gin|rum|cider|champagne|sake|margaritas?|ipa|lager|soju|hard seltzer|tobacco|nicotine|vape|cigarettes?|cannabis|thc|cbd|pharmacy|medicine|gift cards?|allerg\w*)\b/i;
const food = label.refine((value) => !restricted.test(value));
const zip = z.string().regex(/^(?!00000)\d{5}$/);
const id = z.string().regex(/^[\w:-]{1,256}$/);
const quantity = z.number().int().min(1).max(5);
const unit = cents.min(1).max(35000);
export const selectionSchema = z.object({
  zip,
  restaurantId: id,
  itemId: id,
  name: label,
  address: label,
  dish: food,
  quantity,
  priceCents: unit,
});
export type PickupSelection = z.infer<typeof selectionSchema>;
export const quoteSchema = z.object({
  selection: selectionSchema,
  quoteId: z.string().uuid(),
  externalCustomerId: z.string().regex(/^[\w-]{43}$/),
  subtotalCents: cents,
  serviceFeeCents: cents,
  taxCents: cents,
  tipCents: z.literal(0),
  totalCents: unit,
  feeCents: cents,
  expiresAt: z.string().datetime({ offset: true }),
});
export type PickupQuote = z.infer<typeof quoteSchema>;

function addressOf(address: string, postalCode: string) {
  const m = /^(\d[^,]+), *([^,]+), *([A-Z]{2}),? +(\d{5})(?:-\d{4})?(?:, *(?:USA|US))?$/.exec(address);
  if (m && m[4] === postalCode) return { line1: m[1], city: m[2], state: m[3], postalCode };
}
function normalize(s: string) {
  return s.normalize('NFKC').replace(/’/g, "'").replace(/ +/g, ' ').trim().toLowerCase();
}
function unique(items: unknown[], wanted: string) {
  const matches = items.filter((item) => {
    const name = z.object({ name: z.string() }).safeParse(item).data?.name;
    return name && normalize(name) === normalize(wanted);
  });
  if (matches.length === 1) return matches[0];
}
const service = z.object({ id: z.literal('grubhub') });
const searchSchema = z.object({
  networkCoverage: z.literal('verified').optional(),
  unavailableSources: z.array(z.unknown()).max(0).optional(),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
  restaurants: z.array(z.unknown()).max(20),
});
const storeSchema = z.object({
  id,
  name: label,
  address: label,
  service,
  isOpen: z.literal(true),
  orderable: z.literal(true),
  merchantType: z.literal('restaurant'),
  pickupAvailable: z.literal(true).optional(),
  cuisines: z.array(z.string()),
});
const menuSchema = z.object({
  service,
  restaurantId: id,
  orderable: z.literal(true).optional(),
  items: z.array(z.unknown()),
  omittedCategories: z.array(z.unknown()).max(0).optional(),
});
const dishSchema = z.object({
  id,
  name: food,
  priceCents: unit,
  description: z.string().optional(),
  groups: z.array(z.unknown()).max(0),
  fulfillment: z.array(z.string()).optional(),
});

export async function findPickup(input: {
  zip: string;
  restaurant: string;
  item: string;
  quantity: number;
}): Promise<PickupSelection | undefined> {
  const api = client();
  const wanted = z.object({ zip, restaurant: label, item: food, quantity }).safeParse(input).data;
  if (!api || !wanted) return;
  try {
    if (!(await api.free())) return;
    const params = new URLSearchParams({
      address: wanted.zip,
      query: wanted.restaurant,
      fulfillment: 'pickup',
      limit: '20',
      merchantType: 'restaurant',
      orderableOnly: 'true',
    });
    const result = searchSchema.parse(await api.request('/restaurants/search?' + params));
    const store = storeSchema.parse(unique(result.restaurants, wanted.restaurant));
    if (
      !addressOf(store.address, wanted.zip) ||
      store.cuisines.some((c) => restricted.test(c)) ||
      !(await api.free())
    )
      return;
    const { latitude, longitude } = result.location;
    const query = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      zipCode: wanted.zip,
      fulfillment: 'pickup',
    });
    const menu = menuSchema.parse(
      await api.request('/restaurants/' + encodeURIComponent(store.id) + '/menu?' + query),
    );
    if (menu.restaurantId !== store.id) return;
    const dish = dishSchema.parse(unique(menu.items, wanted.item));
    if (
      (dish.fulfillment && !dish.fulfillment.includes('pickup')) ||
      restricted.test(dish.description || '') ||
      dish.priceCents * wanted.quantity > api.cap
    )
      return;
    return {
      zip: wanted.zip,
      name: store.name,
      address: store.address,
      restaurantId: store.id,
      itemId: dish.id,
      dish: dish.name,
      quantity: wanted.quantity,
      priceCents: dish.priceCents,
    };
  } catch {
    return;
  }
}

const providerQuote = z.object({
  service,
  quoteId: quoteSchema.shape.quoteId,
  restaurantName: label,
  externalCustomerId: quoteSchema.shape.externalCustomerId,
  fulfillmentType: z.literal('pickup'),
  realOrder: z.literal(true),
  expired: z.literal(false).optional(),
  orderId: z.undefined().optional(),
  checkoutMode: z.literal('submit'),
  checkoutUsageCredits: cents.max(40),
  orderApiFeeCents: cents.optional(),
  payment: z.object({ mode: z.literal('provider') }).optional(),
  quote: z.object({
    subtotalCents: cents,
    deliveryFeeCents: z.literal(0),
    serviceFeeCents: cents,
    taxCents: cents,
    tipCents: z.literal(0),
    totalCents: unit,
    currency: z.literal('usd'),
    expiresAt: quoteSchema.shape.expiresAt,
  }),
});
function checkQuote(
  data: unknown,
  selection: PickupSelection,
  externalCustomerId: string,
  account: z.infer<typeof accountSchema>,
  cap: number,
): PickupQuote | undefined {
  const offer = providerQuote.parse(data);
  const { subtotalCents, serviceFeeCents, taxCents, tipCents, totalCents, expiresAt } = offer.quote;
  const feeCents = offer.checkoutUsageCredits * account.billing.usageCreditCents;
  if (
    offer.externalCustomerId !== externalCustomerId ||
    offer.restaurantName !== selection.name ||
    (offer.orderApiFeeCents !== undefined && offer.orderApiFeeCents !== feeCents) ||
    subtotalCents !== selection.priceCents * selection.quantity ||
    subtotalCents + serviceFeeCents + taxCents !== totalCents ||
    totalCents + feeCents > Math.min(cap, account.balanceCents) ||
    totalCents > account.dailyOrders.remainingCents ||
    !(Date.parse(expiresAt) > Date.now() + 5000)
  )
    return;
  return {
    selection,
    externalCustomerId,
    quoteId: offer.quoteId,
    subtotalCents,
    serviceFeeCents,
    taxCents,
    tipCents,
    totalCents,
    feeCents,
    expiresAt,
  };
}
export async function quotePickup(
  input: PickupSelection,
  contact: { name: string; phone: string },
  actor: string,
): Promise<PickupQuote | undefined> {
  const api = client();
  try {
    const selection = selectionSchema.parse(input);
    const deliveryAddress = addressOf(selection.address, selection.zip);
    const name = z
      .string()
      .trim()
      .max(80)
      .regex(/^[\p{L}][\p{L}’'-]*(?: [\p{L}][\p{L}’'-]*)+$/u)
      .parse(contact.name);
    const digits = contact.phone.replace(/[ ().-]/g, '');
    if (
      !api ||
      actor !== api.operator ||
      !deliveryAddress ||
      suspicious(name) ||
      !/^(?:\+?1)?[2-9]\d{2}[2-9]\d{6}$/.test(digits) ||
      selection.priceCents * selection.quantity > api.cap
    )
      return;
    const account = await api.free();
    if (!account) return;
    const externalCustomerId = api.customerId;
    const data = await api.request('/orders/quote', {
      externalCustomerId,
      restaurantId: selection.restaurantId,
      restaurantName: selection.name,
      fulfillmentType: 'pickup',
      recipient: { name, phone: '+1' + digits.slice(-10) },
      deliveryAddress,
      tipCents: 0,
      items: [{ id: selection.itemId, quantity: selection.quantity, optionIds: [] }],
    });
    return checkQuote(data, selection, externalCustomerId, account, api.cap);
  } catch {
    return;
  }
}

const receiptSchema = z.object({
  id: z.string().uuid(),
  quoteId: z.string().uuid(),
  status: z.literal('confirmed'),
  externalCustomerId: quoteSchema.shape.externalCustomerId,
  restaurantName: label,
  service,
  fulfillmentType: z.literal('pickup'),
  totalCents: unit,
  providerOrderId: z.string().regex(/^[\w-]{1,80}$/),
  refundStatus: z.literal('none').optional(),
  refundedCents: z.literal(0).optional(),
  tracking: z.object({ status: z.string() }).optional(),
  items: z.array(z.object({ name: food, quantity })).length(1),
});
type PickupResult = { status: 'verified' | 'uncertain' | 'stopped'; reference?: string };
export async function submitPickup(
  input: PickupQuote,
  actionId: string,
  claim: () => Promise<boolean>,
  current: () => Promise<boolean>,
): Promise<PickupResult> {
  const stopped = { status: 'stopped' } as const,
    uncertain = { status: 'uncertain' } as const;
  const api = client();
  let sent = false;
  try {
    const q = quoteSchema.parse(input);
    const fresh = () => Date.parse(q.expiresAt) > Date.now() + 5000;
    if (
      !api ||
      q.externalCustomerId !== api.customerId ||
      !/^[\w:-]{8,160}$/.test(actionId) ||
      !fresh() ||
      !(await current())
    )
      return stopped;
    const account = await api.free();
    if (!account) return stopped;
    const reread = checkQuote(
      await api.request('/quotes/' + q.quoteId),
      q.selection,
      q.externalCustomerId,
      account,
      api.cap,
    );
    if (
      !reread ||
      JSON.stringify(quoteSchema.parse(reread)) !== JSON.stringify(q) ||
      !(await current()) ||
      !(await claim()) ||
      !(await current()) ||
      !api.enabled() ||
      !fresh()
    )
      return stopped;
    sent = true;
    // Exactly one write. A lost response can only lead to read-only reconciliation.
    const posted = await api
      .request(
        '/orders',
        { quoteId: q.quoteId, confirmRealOrder: true, maxTotalCents: q.totalCents },
        actionId,
      )
      .catch(() => undefined);
    const identity = z.object({ id: z.string().uuid() });
    const order =
      identity.safeParse(posted).data ??
      identity.parse(await api.request('/orders/by-key', undefined, actionId));
    const receipt = receiptSchema.parse(await api.request('/orders/' + order.id));
    if (
      receipt.id !== order.id ||
      receipt.quoteId !== q.quoteId ||
      receipt.externalCustomerId !== q.externalCustomerId ||
      receipt.restaurantName !== q.selection.name ||
      receipt.totalCents !== q.totalCents ||
      /cancel|fail|refund|rejected/i.test(receipt.tracking?.status || '') ||
      receipt.items[0].name !== q.selection.dish ||
      receipt.items[0].quantity !== q.selection.quantity
    )
      return uncertain;
    return { status: 'verified', reference: receipt.providerOrderId };
  } catch {
    return sent ? uncertain : stopped;
  }
}
