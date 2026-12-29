import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { bookingPageURL, inspectBookingPage } from './booking-page';
import { publishedBooking } from './concierge-discovery';
import { safeLink } from './computer-request';
import { documentHtml } from './public-document';
import { calendarCooldown, calendarProvider, setmoreProvider } from './public-calendar-guard';
import { browserUseChoice, eligible, menu, type Goal } from './web-agent-browser-use';
import { createHandoff } from './web-agent-live';
import { renderBookingPage } from './web-agent-render';
import type { stagehandChoice } from './web-agent-stagehand';

type Options = {
  goal?: Exclude<Goal, 'cancellation'>;
  target?: string;
  service?: string;
  read?: typeof documentHtml;
  render?: typeof renderBookingPage;
  primary?: typeof stagehandChoice;
  alternate?: typeof browserUseChoice;
  signal?: AbortSignal;
};
type Result = { url: URL; html: string };
const excluded = new Set([
  'style',
  'script',
  'svg',
  'math',
  'template',
  'noscript',
  'object',
  'iframe',
  'embed',
  'textarea',
  'canvas',
  'audio',
  'video',
  'xmp',
]);

// The only model output we honor is an index into this page's menu. Never
// use a model-supplied URL, script, form action, selector or field value.
function analyze(url: URL, html: string, goal: Goal, target?: string, service?: string) {
  if (Buffer.byteLength(html) > 1536 * 1024 || html.split('<', 20002).length > 20000) throw Error();
  let depth = 0;
  const doc = parse(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      onItemPush() {
        if (++depth > 120) throw Error();
      },
      onItemPop() {
        depth--;
      },
    },
  });
  const links = new Map<string, string>();
  const exact = new Map<string, string>();
  const clean = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const requested = service && clean(service);
  let form = false,
    guarded = false;
  function visit(node: Tree.ChildNode, inside = false): string {
    if ('value' in node) return node.value.slice(0, 100);
    if (!('tagName' in node)) return '';
    const get = (k: string) => node.attrs.find((a) => a.name === k && !a.namespace)?.value;
    const tag = node.tagName;
    if (tag === 'base' || (tag === 'meta' && get('http-equiv')?.trim().toLowerCase() === 'refresh'))
      throw Error();
    if (
      excluded.has(tag) ||
      ['hidden', 'inert', 'disabled'].some((k) => get(k) !== undefined) ||
      ['aria-hidden', 'aria-disabled'].some((k) => get(k)?.trim().toLowerCase() === 'true') ||
      /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s|!|;|$)/i.test(get('style') ?? '')
    )
      return '';
    if (
      tag === 'form' &&
      target &&
      get('method')?.toLowerCase() === 'post' &&
      get('action') &&
      URL.parse(get('action')!, url)?.href === target
    )
      form = true;
    if (
      tag === 'input' &&
      (get('type')?.trim().toLowerCase() === 'password' ||
        /^(?:cc-|one-time-code)/i.test(get('autocomplete') ?? ''))
    )
      guarded = true;
    const body = node.childNodes
      .map((n) => visit(n, inside || tag === 'form'))
      .join(' ')
      .slice(0, 180)
      .trim();
    if (
      tag === 'form' &&
      !target &&
      /\b(?:book(?:ing)?s?|reservations?|reserve|appointments?|wait ?list|schedule|availability|slots?)\b/i.test(
        [get('id'), get('name'), get('aria-label'), get('action'), body, url.pathname]
          .join(' ')
          .replace(/[_-]/g, ' '),
      )
    )
      form = true;
    // Some JS routers publish their destination on a button. Use the
    // literal URL only. Never evaluate the site's event handler.
    const button = tag === 'button' && get('type')?.toLowerCase() === 'button' && get('form') === undefined;
    if (
      (tag !== 'a' && !button) ||
      inside ||
      get('download') !== undefined ||
      get('ping') !== undefined ||
      node.attrs.some((a) => a.name.startsWith('on'))
    )
      return body;
    if (button && get('data-href') && get('data-url') && get('data-href') !== get('data-url')) return '';
    const href = (button ? (get('data-href') ?? get('data-url')) : get('href')) ?? '';
    if (!href || href.startsWith('//') || /(?:^|\/)\.{1,2}(?:\/|$)|[\p{C}]/u.test(href)) return '';
    const safe = safeLink(url, href);
    if (!safe || bookingPageURL(safe)?.href !== safe) return '';
    const caption = (get('aria-label') || body || get('title') || '').replace(/\s+/g, ' ').trim();
    // Match service menus locally. Do not expose the request, business or
    // free-form link text to a model. Reject conflicting visible labels.
    const subject = (label: string) =>
      clean(label)
        .replace(/^(?:book|schedule|reserve|choose|select|view (?:times|availability) for) (?:an? )?/, '')
        .replace(/ (?:appointments?|availability|times|slots|sessions)$/, '');
    const matches = (label: string) => clean(label) === requested || subject(label) === requested;
    const specific = requested && matches(caption) && (!body.trim() || matches(body));
    const label = specific ? 'view availability' : menu([caption], goal)?.[0];
    if (
      !label ||
      !eligible(label, goal) ||
      /\b(?:policy|faq|help|information|rules|terms|how|details|contact|about|pricing)\b/.test(label)
    )
      return '';
    const path = new URL(safe).pathname.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^a-z0-9]+/gi, ' ');
    if (
      !/\b(?:book(?:ing)?s?|reserve|reservations?|schedule|times?|availability|openings|calendar|slots?|appointments?|visits?|sessions?|classes|services?|tables?|waitlist)\b/i.test(
        path,
      ) ||
      /\b(?:commit|save|change|modify|pay|payment|deposit|complete|finish|confirm|cancel|apply|join|place|start|hold|lock|subscribe|policy|terms|faq|help|docs|blog|about|info|manage|details|request|create|newuser)\b/i.test(
        path,
      )
    )
      return '';
    if (specific) exact.set(safe, label);
    else links.set(safe, label);
    return body;
  }
  doc.childNodes.forEach((n) => visit(n));
  return { form, guarded, links: exact.size ? exact : links };
}

export async function navigateBooking(start: URL, options: Options = {}): Promise<Result | undefined> {
  const {
    goal = 'booking',
    target,
    read = documentHtml,
    render = renderBookingPage,
    primary = async (labels, goal, signal) => {
      const sdk = await import('./web-agent-stagehand');
      return sdk.stagehandChoice(labels, goal, signal);
    },
    alternate = browserUseChoice,
  } = options;
  if (
    process.env.HUGO_WEB_AGENT !== '1' ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    bookingPageURL(start.href)?.href !== start.href ||
    start.search ||
    (target && URL.parse(target)?.origin !== start.origin)
  )
    return;
  const timeout = AbortSignal.timeout(19500);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const calendar = calendarProvider(start.href) === setmoreProvider;
  const seen = new Set<string>();
  let url = new URL(start);
  let asked = false,
    rendered = false;
  try {
    if (calendar && (await calendarCooldown.blocked(setmoreProvider))) return;
    for (let hop = 0; hop <= 3; hop++) {
      signal.throwIfAborted();
      if (seen.has(url.href) || url.origin !== start.origin) return;
      seen.add(url.href);
      if (calendar && calendarCooldown.paused(setmoreProvider)) return;
      let html = await read(
        new URL(url),
        undefined,
        signal,
        calendar ? (retry) => calendarCooldown.limit(setmoreProvider, retry) : undefined,
      );
      signal.throwIfAborted();
      let page = analyze(url, html, goal, target, options.service);
      if (!page.form && !page.guarded && !page.links.size && !rendered) {
        rendered = true;
        const dom = await render(new URL(url), signal);
        signal.throwIfAborted();
        if (dom) {
          html = dom;
          page = analyze(url, html, goal, target, options.service);
        }
      }
      if (target && page.guarded) return;
      if (page.form || page.guarded || !page.links.size)
        return target && !page.form ? undefined : { url, html };
      if (hop === 3) return;
      const links = [...page.links.entries()].filter(([href]) => !seen.has(href));
      if (!links.length) return;
      let choice = 0;
      if (links.length > 1) {
        // At most one model decision (plus one independent fallback) per journey.
        // Repeated labels can be different branches. Don't pick one for the user.
        const labels = menu(
          links.map(([, label]) => label),
          goal,
        );
        if (!labels || asked) return;
        asked = true;
        const valid = (i: unknown): i is number =>
          typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < links.length;
        const selected = await primary(
          [...labels],
          goal,
          AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        ).catch(() => undefined);
        signal.throwIfAborted();
        const index = valid(selected)
          ? selected
          : await alternate([...labels], goal, signal).catch(() => undefined);
        if (!valid(index)) return;
        choice = index;
      }
      url = new URL(links[choice][0]);
    }
  } catch {
    // Expired, redirected, unsupported or unverifiable. No retry or write.
  }
}

// Only reached by fresh, private Meta DMs. A link preview does not open a session.
export async function bookingHelp(start: URL, options: Options = {}, liveOnly = false) {
  const page = liveOnly ? undefined : await navigateBooking(start, options);
  const url = page?.url ?? start;
  const reply = (text: string) => ({ text, browserPage: url.href, omitQuote: true as const });
  const published = page && publishedBooking(url, page.html);
  if (published && new URL(published).origin !== start.origin)
    return {
      text:
        'Here’s the booking link from ' +
        url.hostname +
        '. You can finish there. Nothing submitted.\n' +
        published,
      omitQuote: true as const,
      browserPage: undefined,
    };
  const link = await createHandoff(url.href);
  if (liveOnly && !link)
    return reply('Live View isn’t set up for that site. You can open it directly here.\n' + url.href);
  const message = page ? await inspectBookingPage(url, async () => page.html) : undefined;
  const details = message?.startsWith('The form asks')
    ? message.split('Finish on the original page.')[0].trim() + ' '
    : '';
  if (link)
    return reply(
      details +
        'Take over on ' +
        url.hostname +
        ' for 2 minutes. Open this link within 5 minutes. Nothing submitted.\n' +
        link,
    );
  if (page && url.href !== start.href)
    return reply(details + 'Here’s the page I found. Nothing submitted.\n' + url.href);
  return reply(
    message ??
      'I couldn’t verify a booking page. Nothing submitted. You can check the original site here.\n' +
        start.href,
  );
}

// Resolve "open it" only to the public destination on the last signed private reply. A
// third party, a model reply or a link from a stale conversation can't supply it.
export function liveRequest(text: string, prior?: string) {
  const command = text
    .replace(/^(?:hey )?hugo[, ]+/i, '')
    .replace(/^(?:(?:can|could) (?:you|u) |please )?/i, '')
    .trim();
  if (
    !/^(?:(?:show|open|start|launch)(?: me)? (?:the )?live ?view(?: (?:for )?https:\/\/\S+)?|open (?:it|that|this|https:\/\/\S+) in live ?view)[.!?]*$/i.test(
      command,
    )
  )
    return;
  const url = bookingPageURL(/https?:\/\//i.test(command) ? text : (prior ?? ''));
  return { url };
}
