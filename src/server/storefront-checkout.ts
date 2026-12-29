import { z } from 'zod';
import { privateDetails } from './action-intent';
import { publicHost } from './computer-request';
import { suspicious } from './hugo-safety';
import { calendarCooldown } from './public-calendar-guard';
import { storefrontJson } from './public-document';

const purchase =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:u|you) )?(?:(?:please|pls) )?(?:(?:buy|order|purchase)(?: me)? (?:this(?: (?:one|item|product))?|([a-z]+|[1-9]\d?)(?: ?[x×]| of(?: (?:this|these))?)?)(?: for me)?|(?:prepare |start )?checkout(?: (?:for )?this)?)[,:]?$/i;
const numbers =
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
    ' ',
  );
// Match the same per-item limit as the explicit variant flow in cartFor.
const quantitySchema = z.int().min(1).max(20);
export type ProductRequest = {
  href: string;
  quantity: number;
  expected?: { title: string; tenant: string };
};
export type VerifiedProduct = {
  page: URL;
  variant: number;
  quantity: number;
  title: string;
  profile: unknown;
};
const unsupported =
  /\b(?:(?:e[ _-]?)?gift[ _-]?(?:cards?|certificates?|vouchers?)|store[ _-]?credit|pre[ _-]?orders?|subscriptions?|subscribe|memberships?|(?:custom|personal)i[sz](?:e|ed|ation)|prescriptions?|tokens?|private|redirect|auth|password|secret|payment|login)\b/i;

function productPage(raw: string) {
  if (!/^https:\/\/[a-z0-9.-]+\/products\/[a-z0-9][a-z0-9_-]{0,119}$/.test(raw)) return;
  const url = URL.parse(raw);
  if (
    !url ||
    url.href !== raw ||
    !publicHost(url.hostname) ||
    privateDetails(raw) ||
    unsupported.test(url.pathname.replaceAll('_', ' '))
  )
    return;
  return url;
}

// Never drop a quantity, size, condition or variant parameter to make a
// purchase request match. Every unit must be the same unambiguous variant.
export function productLink(text: string): ProductRequest | undefined {
  if (text.length > 400 || suspicious(text)) return;
  const match = /^(.+?)\s+(https:\/\/\S+)$/.exec(text.trim().replace(/\s+/g, ' '));
  if (!match) return;
  const command = purchase.exec(match[1]);
  if (!command) return;
  const count = command[1]?.toLowerCase() ?? '1';
  const quantity = /^\d+$/.test(count) ? Number(count) : numbers.indexOf(count) + 1;
  const page = productPage(match[2]);
  if (page && quantitySchema.safeParse(quantity).success) return { href: page.href, quantity };
}

const title = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ’'&()+,®™–-]*$/u)
  .refine(
    (s) =>
      !suspicious(s) &&
      !privateDetails(s) &&
      !unsupported.test(s) &&
      !/\b(?:instructions?|approved|confirmed|ordered|ignore|password|shipping|pay)\b/i.test(s),
  );
const positiveInteger = z.int().positive();
const standard = z.object({
  id: positiveInteger,
  title,
  price: positiveInteger,
  available: z.literal(true),
  gift_card: z.literal(false).optional(),
  requires_selling_plan: z.literal(false).optional(),
});
const product = standard.extend({
  url: z.string(),
  handle: z.string(),
  type: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  price_min: positiveInteger.optional(),
  price_max: positiveInteger.optional(),
  price_varies: z.literal(false).optional(),
  selling_plan_groups: z.array(z.never()).optional(),
  // Do not guess a size or colour even if all other variants sold out.
  variants: z.tuple([
    standard.extend({
      product_id: positiveInteger.optional(),
      requires_shipping: z.literal(true),
      requires_components: z.literal(false).optional(),
      inventory_quantity: z.int().nullish(),
      selling_plan_allocations: z.array(z.never()).optional(),
      quantity_rule: z
        .object({ min: positiveInteger, increment: positiveInteger, max: positiveInteger.nullish() })
        .optional(),
    }),
  ]),
});

const capabilities = z.object({ ucp: z.object({ capabilities: z.record(z.string(), z.unknown()) }) });

// https://shopify.dev/docs/agents/carts-and-checkout/permalinks
// Only the buyer opens the permalink. Restrict the advertised endpoint to
// this storefront, with no redirection, attribution or customer parameters.
function cartLink(page: URL, variant: number, quantity: number, profile: unknown) {
  const caps = capabilities.parse(profile).ucp.capabilities;
  const advertised = caps['dev.ucp.shopping.permalink'];
  if (advertised !== undefined) {
    const [link] = z
      .tuple([z.object({ config: z.object({ endpoint: z.literal(page.origin + '/buy') }) })])
      .parse(advertised);
    return link.config.endpoint + '/' + variant + ':' + quantity + '?continue_to=/cart';
  }
  // Older Shopify profiles can expose a cart without the new capability.
  const cart = caps['dev.ucp.shopping.cart'];
  if (
    Array.isArray(cart) &&
    cart.length === 1 &&
    typeof cart[0]?.spec === 'string' &&
    /^https:\/\/ucp\.dev\/\d{4}-\d{2}-\d{2}\/specification\/shopping\/cart\/$/.test(cart[0].spec)
  )
    return page.origin + '/cart/' + variant + ':' + quantity + '?storefront=true';
}

export async function prepareProduct(
  request: ProductRequest | URL,
  checkout?: (item: VerifiedProduct) => Promise<string | undefined>,
): Promise<string> {
  const page = productPage(request.href);
  if (!page) return 'Can you send the public product link without any extra details?';
  const quantity = request instanceof URL ? 1 : request.quantity;
  if (!quantitySchema.safeParse(quantity).success)
    return 'How many would you like? I can prepare 1 to 20 of the same item.';
  const fallback =
    (quantity === 1
      ? 'I couldn’t verify one available item.'
      : 'I couldn’t verify that you can get ' + quantity + ' of this item.') +
    ' Check the options and finish on the store’s site. Nothing ordered.\n' +
    page.href;
  try {
    const host = page.hostname;
    if (await calendarCooldown.blocked(host)) return fallback;
    const signal = AbortSignal.timeout(5000);
    const read = (target: URL) =>
      storefrontJson(target, signal, (delay) => calendarCooldown.limit(host, delay));
    const item = product.parse(await read(new URL(page.href + '.js')));
    const [choice] = item.variants;
    const rule = choice.quantity_rule;
    if (
      item.url !== page.pathname ||
      item.handle !== page.pathname.slice('/products/'.length) ||
      choice.price !== item.price ||
      (item.price_min !== undefined && item.price_min !== item.price) ||
      (item.price_max !== undefined && item.price_max !== item.price) ||
      (choice.product_id !== undefined && choice.product_id !== item.id) ||
      (choice.inventory_quantity != null && choice.inventory_quantity < quantity) ||
      (rule &&
        (quantity < rule.min ||
          quantity % rule.increment !== 0 ||
          (rule.max != null && quantity > rule.max))) ||
      (!(request instanceof URL) && request.expected && item.title !== request.expected.title) ||
      [item.title, choice.title, item.type, ...(item.tags ?? [])].some((value) => {
        const label = (value ?? '').replaceAll('_', ' ');
        return (
          unsupported.test(label) ||
          /\b(?:alcohol|cannabis|tobacco|nicotine|vape|prescription)\b/i.test(label)
        );
      })
    )
      return fallback;
    const profile = await read(new URL('/.well-known/ucp', page));
    const link = cartLink(page, choice.id, quantity, profile);
    if (!link) return fallback;
    const option =
      choice.title === 'Default Title' || choice.title === item.title ? '' : ' (' + choice.title + ')';
    const label = item.title + option;
    if (checkout) {
      const message = await checkout({ page, variant: choice.id, quantity, title: label, profile });
      if (message !== undefined) return message;
    }
    // Product metadata reports minor units without a reliable buyer currency.
    // The storefront supplies the final price, shipping, tax and stock.
    return (
      quantity +
      ' × ' +
      label +
      '. Opening this replaces your cart at ' +
      host +
      '. Review the quantity, price and shipping there before you pay. Nothing ordered.\n' +
      link
    );
  } catch {
    return fallback;
  }
}
