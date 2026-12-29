import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { z } from 'zod';
import { bookingPageURL } from './booking-page';
import { merchant, type ConciergeVenue } from './concierge-browser';
import { multipleBookings, suspicious } from './hugo-safety';
import { documentHtml } from './public-document';
import { validFormURL } from './request-form';
import { serviceIntent } from './service-request';

function publicURL(raw: string) {
  const url = bookingPageURL(raw);
  if (url?.href !== raw || !validFormURL(raw) || /(?:^|\.)cal\.com$/.test(url.hostname)) return;
  return url;
}

// This only authorizes reading the public link. The caller still has to
// match the requested service and all constraints against the discovered venue.
export function guestRequestURL(text: string): string | undefined {
  if (text.length > 600 || multipleBookings(text)) return;
  const raw = text.match(/(?:^|\s)(https:\/\/\S+)/)?.[1];
  if (!raw || bookingPageURL(text)?.href !== raw || !publicURL(raw)) return;
  const body = text.replace(raw, '').trim().replace(/\s+/g, ' ');
  if (
    !/^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:book|reserve|schedule|make|get me|get us) /i.test(
      body,
    ) ||
    /\b(?:if|unless|instead|or|maybe|never|not|don['’]?t|cancel|already|remind\w*|waitlist|pay|deposit|call)\b/i.test(
      body,
    )
  )
    return;
  const intent = serviceIntent(text);
  if (intent?.kind === 'sensitive') return;
  if (intent?.label || /\b(?:table|dinner|lunch|brunch|reservation)\b/i.test(body)) return raw;
}

const label = z
  .string()
  .refine(
    (s) =>
      s === s.trim() &&
      !suspicious(s) &&
      !/\.[a-z]|\d{5}|\b(?:password|verification|payment|deposit|instructions?|confirm|approve|sms|text me)\b/i.test(
        s,
      ),
  );
const business = z.strictObject({
  '@context': z.literal('https://schema.org'),
  '@type': z.literal('LocalBusiness'),
  name: label,
  address: z.strictObject({
    '@type': z.literal('PostalAddress').optional(),
    addressLocality: label,
  }),
  potentialAction: z.strictObject({
    '@type': z.literal('ReserveAction'),
    target: z.string(),
    object: z.strictObject({
      '@type': z.literal('Service'),
      name: z.string().min(2).max(60),
      duration: z.string().regex(/^PT[1-9]\d{0,2}M$/),
    }),
  }),
});

// A merchant can mark a menu in the head, or explicitly expose its own
// standard auto-submit form. Plain schema markup never grants write access.
// Never execute a tool description, page script or remote JSON-LD context.
function declaration(html: string) {
  if (Buffer.byteLength(html) > 128 * 1024 || html.split('<', 3001).length > 3000) return;
  const page = parse(html, {
    onParseError(error) {
      if (error.code === 'duplicate-attribute') throw Error('Ambiguous HTML');
    },
  });
  const meta = new Map<string, string>();
  let json: string | undefined;
  let tool: { action: string; name: string; description: string } | undefined;
  let forms = 0;
  let scripted = false;
  function visit(node: Tree.ChildNode, inHead = false, depth = 0) {
    if (depth > 64) throw Error('Page too deep');
    if (!('tagName' in node)) return;
    const attr = (name: string) => node.attrs.find((a) => !a.namespace && a.name === name)?.value;
    if (
      node.tagName === 'base' ||
      (node.tagName === 'meta' && attr('http-equiv')?.trim().toLowerCase() === 'refresh')
    )
      throw Error('Page redirects');
    if (
      node.attrs.some((a) => a.name.startsWith('on')) ||
      (node.tagName === 'script' && attr('type')?.toLowerCase() !== 'application/ld+json')
    )
      scripted = true;
    if (node.tagName === 'form') {
      forms++;
      const name = attr('toolname'),
        description = attr('tooldescription');
      if (name !== undefined || description !== undefined || attr('toolautosubmit') !== undefined) {
        const action = attr('action');
        if (
          !action ||
          !name ||
          !description ||
          description.length > 180 ||
          suspicious(description) ||
          !/^(?:book|reserve|schedule)[_-]?(?:appointment|service|table|reservation|slot|class)$/i.test(
            name,
          ) ||
          !/\b(?:book|schedule|reserve)\b/i.test(description) ||
          /\b(?:do not|not|no |must|unless|payment|deposit|charge|fee|consent|terms|agree|review|draft|test|preview|cancel|waitlist)\b/i.test(
            description,
          ) ||
          !['', 'true'].includes(attr('toolautosubmit') ?? 'missing') ||
          attr('method')?.toLowerCase() !== 'post' ||
          node.attrs.some((a) =>
            ['target', 'hidden', 'disabled', 'style', 'inert', 'aria-hidden', 'onsubmit'].includes(a.name),
          )
        )
          throw Error('Unsafe declaration');
        tool = { name, action, description };
      }
    }
    const key = attr('name')?.trim().toLowerCase();
    if (node.tagName === 'meta' && key?.startsWith('hugo-guest-')) {
      if (
        !inHead ||
        meta.has(key) ||
        !['hugo-guest-booking', 'hugo-guest-timezone', 'hugo-guest-currency'].includes(key)
      )
        throw Error('Ambiguous opt-in');
      meta.set(key, attr('content') ?? '');
    }
    if (node.tagName === 'script' && attr('type')?.trim().toLowerCase() === 'application/ld+json') {
      const [text] = node.childNodes;
      if (!inHead || json !== undefined || attr('src') !== undefined || !text || !('value' in text))
        throw Error('Ambiguous business');
      json = text.value;
    }
    for (const child of node.childNodes) visit(child, node.tagName === 'head', depth + 1);
  }
  for (const child of page.childNodes) visit(child);
  const optIn = meta.get('hugo-guest-booking');
  if ((optIn !== 'v1' && (optIn !== undefined || !tool)) || !json || json.length > 8192) return;
  if (tool && (forms !== 1 || scripted)) return;
  return { meta, tool, data: business.parse(JSON.parse(json)) };
}

export async function discoverGuest(
  url: string,
  read: (page: URL) => Promise<string> = (page) => documentHtml(page, undefined, AbortSignal.timeout(5000)),
): Promise<ConciergeVenue | undefined> {
  try {
    const page = publicURL(url);
    if (!page) return;
    const result = declaration(await read(page));
    if (!result) return;
    const { meta, data, tool } = result;
    const { target, object } = data.potentialAction;
    const submit = publicURL(target);
    // One host can serve many shops. Only accept a sibling booking endpoint.
    if (!submit || !['book', 'reserve'].some((op) => new URL(op, page).href === submit.href)) return;
    if (tool && ![target, submit.pathname, submit.pathname.split('/').at(-1)].includes(tool.action)) return;
    const service = object.name.toLowerCase();
    if (tool && /table/i.test(tool.name) && !['restaurant', 'table', 'dining'].includes(service)) return;
    if (
      !['restaurant', 'table', 'dining'].includes(service) &&
      serviceIntent('book a ' + service + ' ' + url)?.label !== service
    )
      return;
    const area = data.address.addressLocality;
    const vancouver = area.toLowerCase() === 'vancouver';
    const timeZone = meta.get('hugo-guest-timezone') ?? (vancouver ? 'America/Vancouver' : undefined);
    const currency = meta.get('hugo-guest-currency') ?? (vancouver ? 'CAD' : undefined);
    if (
      !timeZone ||
      !/^America\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.test(timeZone) ||
      (vancouver && (timeZone !== 'America/Vancouver' || currency !== 'CAD'))
    )
      return;
    const venue = {
      url,
      submitUrl: target,
      navigate: true,
      ...(tool && { formTool: createHash('sha256').update(JSON.stringify(tool)).digest('hex') }),
      name: data.name,
      area,
      service,
      durationMinutes: Number(object.duration.slice(2, -1)),
      currency,
      timeZone,
    };
    const id = 'guest-' + createHash('sha256').update(JSON.stringify(venue)).digest('base64url');
    return merchant.parse({ id, ...venue });
  } catch {
    return;
  }
}
