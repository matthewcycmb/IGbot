import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { bookingPageURL } from './booking-page';
import { publicHost, safeLink } from './computer-request';
import { documentHtml } from './public-document';

// Only public scheduling pages on these providers may leave the venue's
// own origin. No arbitrary redirect, email, invitation or customer token.
function provider(raw: string) {
  if (
    raw.length > 320 ||
    !/^https:\/\/[a-z0-9.-]+\/[a-z0-9_./-]*(?:\?[a-z0-9=&]+)?$/i.test(raw) ||
    /\/\.{1,2}(?:\/|$)/.test(raw)
  )
    return;
  const url = URL.parse(raw);
  if (!url || !publicHost(url.hostname) || url.href !== raw) return;
  if (
    /^https:\/\/(?:app\.)?acuityscheduling\.com\/schedule\.php\?owner=\d{1,10}$/.test(raw) ||
    /^https:\/\/www\.opentable\.(ca|com)\/restref\/client\/?\?rid=\d{1,9}$/.test(raw) ||
    /^https:\/\/gosnappy\.io\/lineup\/\?(?:force=true&)?storeId=\d{4}$/.test(raw) ||
    /^https:\/\/(?:squareup\.com|square\.site)\/appointments\/book\/[A-Za-z0-9_-]{6,32}(?:\/[a-z0-9-]+)?\/?$/.test(
      raw,
    )
  )
    return url.href;
  if (url.search) return;
  if (/^https:\/\/[a-z0-9-]+\.setmore\.com\/(?:book\/?)?$/.test(raw)) return url.href;
  if (!bookingPageURL(raw)) return;
  if (
    /^https:\/\/(?:(?:www\.)?opentable\.(?:ca|com)\/r\/|resy\.com\/cities\/|(?:www\.)?exploretock\.com\/|(?:www\.)?fresha\.com\/(?:a|book-now)\/|booksy\.com\/[a-z]{2}-[a-z]{2}\/|calendly\.com\/|(?:www\.)?sevenrooms\.com\/reservations\/)[a-z0-9-]/i.test(
      raw,
    )
  )
    return url.href;
}

const action =
  /\b(?:book|bookings?|reserve|reservations?|schedule|appointments?|waitlist|wait list|join the line|find a table|find a time)\b/i;
const excluded =
  /\b(?:manage|change|cancel|reschedule|logout|login|subscribe|claim|checkout|pay|gift|purchase|shop|confirm|verify|modify|redeem|invoice|account|terms|policy|help|faq|download|confirmation|edit|auth|update|payment|contact|email|phone|deposit|delete|private|redirect)\b/i;
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^a-z0-9]+/gi, ' ');

function destination(source: URL, href: string, label: string, widget: boolean) {
  if (
    !href ||
    href.length > 320 ||
    href.startsWith('//') ||
    (href.includes(':') && !href.startsWith('https://')) ||
    /[#%\\@\s;]/.test(href) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(href)
  )
    return;
  const url = URL.parse(href, source);
  if (!url || url.href === source.href || excluded.test(words(label)) || excluded.test(words(url.pathname)))
    return;
  if (href.startsWith('https://')) {
    if (href !== url.href && href + '/' !== url.href) return;
    const target = provider(url.href);
    if (target && (widget || action.test(words(label)) || action.test(words(url.pathname)))) return target;
  }
  if (!action.test(words(url.pathname)) || !(widget || action.test(words(label)))) return;
  const local = safeLink(source, href);
  if (local && bookingPageURL(local)?.href === local) return local;
}

// Inspect an inert page for an unambiguous published link, including
// external booking widgets. These links may be returned but never visited.
export function publishedBooking(source: URL, html: string): string | undefined {
  try {
    if (html.split('<', 12001).length > 12000) return;
    let depth = 0;
    const page = parse(html, {
      treeAdapter: {
        ...defaultTreeAdapter,
        onItemPush() {
          if (++depth > 100) throw Error();
        },
        onItemPop() {
          --depth;
        },
      },
    });
    const results = new Set<string>();
    function visit(n: Tree.ChildNode): string {
      if ('value' in n) return n.value.slice(0, 320);
      if (!('tagName' in n)) return '';
      const attr = (key: string) => n.attrs.find((a) => a.name === key && !a.namespace)?.value;
      if (n.tagName === 'base' || (n.tagName === 'meta' && attr('http-equiv')?.toLowerCase() === 'refresh'))
        throw Error();
      if (
        ['script', 'style', 'template', 'noscript', 'svg', 'object', 'embed', 'form'].includes(n.tagName) ||
        attr('hidden') !== undefined ||
        attr('inert') !== undefined ||
        attr('aria-hidden') === 'true' ||
        /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr('style') ?? '')
      )
        return '';
      const text = n.childNodes.map(visit).join(' ').slice(0, 320);
      const widget =
        n.tagName === 'iframe' || (attr('class') ?? '').split(/\s+/).includes('calendly-inline-widget');
      const href =
        n.tagName === 'a'
          ? attr('href')
          : widget
            ? attr(n.tagName === 'iframe' ? 'src' : 'data-url')
            : undefined;
      if (
        href &&
        attr('download') === undefined &&
        attr('onclick') === undefined &&
        attr('srcdoc') === undefined
      ) {
        const label = [text, attr('aria-label'), attr('title')].join(' ');
        const target = destination(source!, href, label, widget);
        if (target) results.add(target);
      }
      return text;
    }
    page.childNodes.forEach(visit);
    if (results.size === 1) return results.values().next().value;
  } catch {
    /* fall back to the original site */
  }
}

// Prefer a published provider link. If a Google listing points to a business
// homepage, let the same bounded navigator inspect its public booking path.
// Reuse the first response, including the original request's deadline.
export async function discoverBooking(website: string): Promise<string | undefined> {
  if (process.env.HUGO_WEB_ENABLED !== '1') return;
  try {
    const direct = provider(website);
    if (direct) return direct;
    const source = bookingPageURL(website);
    if (!source || (source.href !== website && source.href !== website + '/')) return;
    const signal = AbortSignal.timeout(19500);
    const html = await documentHtml(source, undefined, AbortSignal.any([signal, AbortSignal.timeout(3500)]));
    const published = publishedBooking(source, html);
    if (process.env.HUGO_WEB_AGENT !== '1' || (published && new URL(published).origin !== source.origin))
      return published;
    const { navigateBooking } = await import('./web-agent');
    const page = await navigateBooking(source, {
      signal,
      read: async (url, post, limit) => (url.href === source.href ? html : documentHtml(url, post, limit)),
    });
    if (page) {
      const partner = publishedBooking(page.url, page.html);
      if (partner && new URL(partner).origin !== source.origin) return partner;
      if (page.url.href !== source.href) return page.url.href;
    }
    return published;
  } catch {
    // A read failure, untrusted page or ambiguous branch falls back to the
    // original public website, never a guessed booking URL.
  }
}
