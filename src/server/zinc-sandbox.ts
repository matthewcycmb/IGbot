import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';

// Zinc routes by key, so the empty/default case and all live keys fail closed.
// Fixed fixtures only. No user details, browsing targets or payment methods.
const orders = 'https://api.zinc.com/orders';
const products = [
  'test-success',
  'test-price-exceeded',
  'test-out-of-stock',
  'test-invalid-address',
] as const;
type Product = (typeof products)[number];
const productUrl = (p: Product) => 'https://zinc.com/shop/products/' + p;
const maxPrice = 2500;
const address = {
  first_name: 'Sandbox',
  last_name: 'Agent',
  address_line1: '101 Market St',
  city: 'San Francisco',
  state: 'CA',
  postal_code: '94105',
  phone_number: '4155552671',
  country: 'US',
};

export function zincRequest(text: string): Product | undefined {
  return products.find((product) => text.trim() === 'hugo test checkout ' + productUrl(product));
}

type Result = {
  status: 'verified' | 'failed' | 'pending' | 'uncertain' | 'stopped';
  reference?: string;
  reason?: string;
};

const order = z.object({
  id: z.uuid(),
  metadata: z.object({ sandbox_id: z.uuid() }),
  max_price: z.literal(maxPrice),
  shipping_address: z.object({
    address_line1: z.literal(address.address_line1),
    postal_code: z.literal(address.postal_code),
    country: z.literal(address.country),
  }),
  items: z.array(z.object({ url: z.string(), quantity: z.literal(1), status: z.string() })).length(1),
  status: z.string(),
  job_result: z
    .object({
      success: z.boolean().nullish(),
      error_type: z.string().nullish(),
      price_components: z.object({ total: z.int().positive() }).nullish(),
    })
    .nullish(),
});

export async function runZincSandbox(
  product: Product,
  id: string,
  before: () => Promise<boolean>,
): Promise<Result> {
  const key = process.env.HUGO_ZINC_SANDBOX_KEY;
  if (
    !key ||
    !/^zn_test_[A-Za-z0-9_-]{16,200}$/.test(key) ||
    !products.includes(product) ||
    !z.uuid().safeParse(id).success
  )
    return { status: 'stopped' };
  let sent = false;
  try {
    if (!(await before()) || key !== process.env.HUGO_ZINC_SANDBOX_KEY) return { status: 'stopped' };
    const signal = AbortSignal.timeout(9000);
    const url = productUrl(product);
    const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
    const options = { headers, signal, cache: 'no-store', redirect: 'error', credentials: 'omit' } as const;
    // A single claimed POST. A known duplicate can only be reconciled with
    // a fresh GET whose order metadata, product and ceiling all agree.
    sent = true;
    const response = await fetch(orders, {
      ...options,
      method: 'POST',
      body: JSON.stringify({
        products: [{ url, quantity: 1 }],
        shipping_address: address,
        max_price: maxPrice,
        idempotency_key: id,
        metadata: { sandbox_id: id },
      }),
    });
    const receipt = await response.json();
    if (
      response.status === 400 &&
      product === 'test-invalid-address' &&
      receipt?.error?.code === 'invalid_shipping_address'
    )
      return { status: 'failed', reason: 'invalid_address' };
    const orderId = z
      .uuid()
      .parse(
        response.status === 409
          ? receipt?.error?.details?.order_id
          : response.status === 201
            ? receipt?.id
            : undefined,
      );
    // A checkout may outlive the reply deadline. Preserve a known pending
    // result, then let the requester reconcile it using GET only.
    let result: Result = { status: 'uncertain' };
    for (const pause of [0, 1500, 1500, 1900]) {
      if (pause) await wait(pause, undefined, { signal });
      result = await readOrder(orderId, id, product, key, signal);
      if (result.status !== 'pending') break;
    }
    return result;
  } catch {
    // A network error or malformed receipt is never grounds for a retry.
  }
  return { status: sent ? 'uncertain' : 'stopped' };
}

async function readOrder(
  orderId: string,
  id: string,
  product: Product,
  key: string,
  signal: AbortSignal,
): Promise<Result> {
  const read = await fetch(orders + '/' + orderId, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + key },
    signal,
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
  });
  if (!read.ok) {
    await read.body?.cancel();
    return { status: 'uncertain' };
  }
  return validateReceipt(order.parse(await read.json()), orderId, id, product);
}

function validateReceipt(
  current: z.infer<typeof order>,
  orderId: string,
  id: string,
  product: Product,
): Result {
  const item = current.items[0],
    job = current.job_result;
  if (current.id !== orderId || current.metadata.sandbox_id !== id || item.url !== productUrl(product))
    return { status: 'uncertain' };
  if (current.status === 'pending' || current.status === 'in_progress') return { status: 'pending' };
  if (
    current.status === 'order_failed' &&
    job?.success === false &&
    ((product === 'test-out-of-stock' && job.error_type === 'out_of_stock') ||
      (product === 'test-price-exceeded' && job.error_type === 'max_price_exceeded'))
  )
    return { status: 'failed', reason: job.error_type };
  if (
    product === 'test-success' &&
    current.status === 'order_placed' &&
    job?.success === true &&
    !job.error_type &&
    job.price_components &&
    job.price_components.total <= maxPrice &&
    ['ordered', 'in_transit', 'shipped', 'delivered'].includes(item.status)
  )
    return { status: 'verified', reference: 'ZN-' + orderId };
  return { status: 'uncertain' };
}

// Resolve the durable claim, not the newest provider order or a user-supplied
// ID. Even if the worker lost the POST response, never repeat the write.
export async function checkZincSandbox(id: string, product: Product): Promise<Result> {
  const key = process.env.HUGO_ZINC_SANDBOX_KEY;
  if (
    !key ||
    !/^zn_test_[A-Za-z0-9_-]{16,200}$/.test(key) ||
    !z.uuid().safeParse(id).success ||
    !products.includes(product)
  )
    return { status: 'stopped' };
  try {
    // A cold sandbox list read can take over six seconds. Use a single
    // deadline across both reads, only requesting details for partial lists.
    const signal = AbortSignal.timeout(18000);
    const res = await fetch(orders, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + key },
      signal,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { status: 'uncertain' };
    }
    const list = z
      .object({
        orders: z
          .array(
            z.looseObject({
              id: z.uuid(),
              metadata: z.object({ sandbox_id: z.string().optional() }).nullish(),
            }),
          )
          .max(100),
      })
      .parse(await res.json());
    const matched = list.orders.filter((o) => o.metadata?.sandbox_id === id);
    if (matched.length === 1) {
      const [match] = matched;
      // A complete provider receipt already came from an independent GET.
      // If present but invalid, fail instead of shopping for a different result.
      if ('job_result' in match && 'shipping_address' in match && 'items' in match)
        return validateReceipt(order.parse(match), match.id, id, product);
      return await readOrder(match.id, id, product, key, signal);
    }
  } catch {
    // No order is placed by a receipt check.
  }
  return { status: 'uncertain' };
}
