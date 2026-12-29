import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { z } from 'zod';
import type { AgentRequest } from './agent-types';
import { bookingPageURL } from './booking-page';
import { merchant, type ConciergeVenue } from './concierge-browser';
import { linkedBookingVerb, serviceIntent } from './service-request';
import { suspicious } from './hugo-safety';

const prefix = /^\/(?:[\w-]+\/)*$/;
const dangerous =
  /(?:^|[\/_.-])(?:auth|api-key|login|logout|register|admin|password|token|verify|cancel|delete|unsubscribe|reschedule|pay|purchase|charge|confirm|checkout-success|send|hold|submit|complete|remove|update)(?:[\/_.-]|$)/i;
// Only public, read-only steps within one merchant. The submission destination
// is checked separately. A link, redirect or model choice cannot expand scope.
export function agentPage(url: URL, request: Pick<AgentRequest, 'url' | 'prefix'>) {
  const home = URL.parse(request.url);
  if (
    !home ||
    url.protocol !== 'https:' ||
    url.origin !== home.origin ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !prefix.test(request.prefix) ||
    !url.pathname.startsWith(request.prefix) ||
    url.href.length > 420 ||
    !/^\/(?:[\w-]+\/)*[\w-]*(?:\.(?:html?|php|json|js|css))?$/.test(url.pathname) ||
    dangerous.test(url.pathname)
  )
    return false;
  if (url.searchParams.size > 6) return false;
  for (const [key, value] of url.searchParams) {
    if (
      !/^(date|day|month|start|end|time|slot|service|service_id|staff|party|party_size|guests|size|page|step|category)$/.test(
        key,
      ) ||
      url.searchParams.getAll(key).length !== 1 ||
      !/^[-\w.:+ ]{1,55}$/.test(value) ||
      dangerous.test(value)
    )
      return false;
  }
  return true;
}
export const visitLab = 'https://hugo-instagram.vercel.app/visit-lab/';
const site = z.strictObject({
  url: z.string(),
  prefix: z.string().regex(prefix),
  name: z.string(),
  area: z.string(),
  service: z.string(),
  timeZone: z.string(),
  durationMinutes: z.number().int(),
  currency: z.enum(['CAD', 'USD']),
});
const configuration = z.array(site).max(200);
export type AgentSite = {
  venue: ConciergeVenue;
  prefix: string;
  source: 'approved' | 'published' | 'practice';
};
const lab = {
  url: visitLab + 'studio',
  prefix: '/visit-lab/',
  name: 'Cove Studio',
  area: 'Vancouver',
  service: 'haircut',
  timeZone: 'America/Vancouver',
  durationMinutes: 30,
  currency: 'CAD',
} as const;

export function configuredSites() {
  try {
    return configuration.parse(JSON.parse(process.env.HUGO_AGENT_SITES ?? '[]'));
  } catch {
    return [];
  }
}

// An opt-in must be in the entry page's own head. No form endpoints, JS,
// selectors, custom instructions or additional hosts can be declared.
function ownSite(url: string, html: string) {
  if (!html.includes('hugo-browser-booking') || html.length > 1_572_864) return;
  const doc = parse(html);
  const root = doc.childNodes.find((el) => 'tagName' in el && el.tagName === 'html');
  if (!root || !('tagName' in root)) return;
  const head = root.childNodes.find((el) => 'tagName' in el && el.tagName === 'head');
  if (!head || !('tagName' in head)) return;
  const declarations = head.childNodes.flatMap((el) =>
    'tagName' in el &&
    el.tagName === 'meta' &&
    el.attrs.some((a) => a.name === 'name' && a.value === 'hugo-browser-booking')
      ? [el.attrs.find((a) => a.name === 'content')?.value]
      : [],
  );
  if (declarations.length !== 1 || !declarations[0] || declarations[0].length > 1024) return;
  const declared = site.parse(JSON.parse(declarations[0]));
  if (declared.url !== url || new URL('.', url).pathname !== declared.prefix) return;
  return declared;
}
export function agentSite(url: string, html: string, service: string): AgentSite | undefined {
  try {
    if (process.env.HUGO_BROWSER_BOOKING === '0' || !service || bookingPageURL(url)?.href !== url) return;
    const same = configuredSites().filter((s) => s.url === url && s.service === service);
    if (same.length > 1) return;
    const internal = new URL(url).origin === new URL(visitLab).origin;
    const source = internal ? 'practice' : same.length ? 'approved' : 'published';
    const rule = internal ? lab : (same[0] ?? ownSite(url, html));
    if (!rule || rule.url !== url || service !== rule.service || !agentPage(new URL(url), rule)) return;
    if (service !== 'table' && serviceIntent('book a ' + service + ' ' + url)?.label !== service) return;
    if (
      suspicious(rule.name + ' ' + rule.area) ||
      /\b(?:password|secret|verification|ignore|instructions?|deposit|payment|approved|confirmed|booked)\b/i.test(
        rule.name + ' ' + rule.area,
      )
    )
      return;
    const { prefix: scope, ...data } = rule;
    const id =
      'guest-agent-' +
      createHash('sha256')
        .update(JSON.stringify([rule, source]))
        .digest('hex')
        .slice(0, 36);
    const venue = merchant.parse({ ...data, id, navigate: true, discoverSubmit: true });
    return { venue, prefix: scope, source };
  } catch {
    return;
  }
}

// A natural-language request can skip the pasted link when an authorized
// merchant is explicitly named. Never guess between branches or services.
export function namedAgent(text: string) {
  const words = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');
  if (
    !process.env.HUGO_AGENT_SITES ||
    !linkedBookingVerb.test(words) ||
    /https?:|www\.|\b(?:if|unless|or|not|never|don['’]?t|maybe|cancel|call|waitlist|instead|pay|deposit|check|show)\b/i.test(
      text,
    ) ||
    suspicious(text)
  )
    return;
  const matches = configuredSites().filter((s) => {
    const topic =
      s.service === 'table' ? /\btable\b/.test(words) : (' ' + words + ' ').includes(' ' + s.service + ' ');
    return (
      topic &&
      (' ' + words + ' ').includes(' at ' + s.name.toLowerCase() + ' ') &&
      agentSite(s.url, '', s.service)?.source === 'approved'
    );
  });
  const scoped = matches.filter((s) =>
    (' ' + words + ' ').includes(' at ' + s.name.toLowerCase() + ' in ' + s.area.toLowerCase() + ' '),
  );
  const choice = scoped.length ? scoped : matches;
  if (choice.length === 1) {
    const { url } = choice[0];
    return { url, instruction: words + ' ' + url };
  }
}
