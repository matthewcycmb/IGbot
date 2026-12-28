import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { privateDetails } from './action-intent';
import { publicHost, safeLink } from './computer-request';
import { suspicious } from './hugo-safety';
import { documentHtml } from './public-document';

// Check the raw spelling before URL normalization can discard dot segments,
// credentials, ports or backslashes. Only Snappy's public store selector
// needs a query string. Never strip parameters from a potentially private URL.
function publicPage(raw: string) {
  if (
    raw.length > 320 ||
    !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9_./-]*(?:\?[^\s]+)?)?$/i.test(raw) ||
    /\/\.{1,2}(?:\/|$)/.test(raw) ||
    privateDetails(raw)
  )
    return;
  const url = URL.parse(raw);
  if (!url || !publicHost(url.hostname)) return;
  if (/^https:\/\/gosnappy\.io\/lineup\/\?(?:force=true&)?storeId=\d{4}$/.test(url.href)) return url;
  const segments = (url.hostname + url.pathname).split(/[./_-]/);
  if (
    /[?#]/.test(raw) ||
    /\b(?:key|token|secret|code|ticket|auth|access|reschedule|redeem|complete|webhook|payment|refuse|decline|acceptance|unsubscribe|invitation|magic|jwt|email|phone|sms|check ?in|cancel|confirm|delete|reset|approve|submit|redirect|login|logout)\b/.test(
      words(url.hostname + url.pathname),
    ) ||
    segments.some(
      (s) =>
        s.length > 24 || /^[a-f\d]{12,}$/i.test(s) || (s.length >= 10 && /\d/.test(s) && /[a-z]/i.test(s)),
    ) ||
    (url.pathname !== '/' && safeLink(new URL('/', url), url.pathname) !== url.href)
  )
    return;
  return url;
}

export function bookingPageURL(text: string): URL | undefined {
  if (suspicious(text) || privateDetails(text)) return;
  const match = /(?:^|[\s<(])(https:\/\/[^\s<>)]*)/i.exec(text);
  if (!match || /:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(text.replace(match[0], ' '))) return;
  return publicPage(match[1].replace(/[.,!?]+$/, ''));
}

const fallback =
  'I couldn’t verify the form. Open the original page to finish there. I haven’t submitted anything.';
const omitted = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'noscript',
  'math',
  'canvas',
  'video',
  'audio',
  'xmp',
  'plaintext',
]);
const attr = (el: Tree.Element, name: string) => el.attrs.find((a) => !a.namespace && a.name === name)?.value;
const words = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const booking =
  /\b(?:book(?:ing)?s?|reservations?|reserve|appointments?|wait(?:ing)? ?list|line ?up|queue|schedule)\b/;
const fields: [RegExp, string][] = [
  [/\be ?mail\b/, 'email'],
  [/\b(?:tel|telephone|phone|mobile|cell|cellphone)\b/, 'phone number'],
  [/\b(?:first|given) name\b|\bfname\b/, 'first name'],
  [/\b(?:last|family) name\b|\b(?:lname|surname)\b/, 'last name'],
  [/\b(?:full name|guest name|your name)\b/, 'name'],
  [/\b(?:party size|people|guests|covers|pax|diners|party|headcount)\b/, 'party size'],
  [/\b(?:datetime|date time)\b/, 'date and time'],
  [/\b(?:date|day)\b/, 'date'],
  [/\b(?:time|slot)\b/, 'time'],
  [/\b(?:location|branch|venue)\b/, 'location'],
  [/\b(?:provider|stylist|practitioner|staff)\b/, 'provider'],
  [/\b(?:service|appointment type)\b/, 'service'],
  [/\bname\b/, 'name'],
];
const sms = /\b(?:sms|texts|text (?:messages?|alerts?|updates?|me|notifications?)|consent to text)\b/;
const terms = /\b(?:terms|conditions|t and c)\b/;
const list = new Intl.ListFormat('en', { type: 'conjunction' });

type Form = {
  purpose: string;
  controls: { el: Tree.Element; label?: Tree.Element }[];
  text: string;
};

// Parse inert HTML. No page text, field values, form destinations or links
// leave this function. The only output vocabulary is defined here.
function handoff(html: string, url: URL) {
  if (Buffer.byteLength(html) > 1536 * 1024 || html.split('<', 50002).length > 50001) return fallback;
  let depth = 0;
  const doc = parse(html, {
    scriptingEnabled: false,
    treeAdapter: {
      ...defaultTreeAdapter,
      onItemPush() {
        if (++depth > 256) throw Error();
      },
      onItemPop() {
        depth--;
      },
    },
  });
  const forms: Form[] = [];
  const labels = new Map<string | Tree.Element, string>();
  let page = url.pathname;
  let nodes = 0;
  function visit(node: Tree.ChildNode, level: number, form?: Form, label?: Tree.Element): string {
    if (++nodes > 50000 || level > 256) throw Error();
    if ('value' in node) return node.value.slice(0, 1024);
    if (!('tagName' in node)) return '';
    const tag = node.tagName;
    const get = (key: string) => attr(node, key);
    if (tag === 'meta' && get('http-equiv')?.trim().toLowerCase() === 'refresh') throw Error();
    if (
      omitted.has(tag) ||
      get('hidden') !== undefined ||
      get('inert') !== undefined ||
      get('disabled') !== undefined ||
      get('aria-hidden')?.trim().toLowerCase() === 'true' ||
      /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s|!|;|$)/i.test(get('style') ?? '')
    )
      return '';
    if (tag === 'form') {
      form = { purpose: ['id', 'name', 'action', 'aria-label'].map(get).join(' '), controls: [], text: '' };
      forms.push(form);
    }
    if (tag === 'label') label = node;
    const type = get('type')?.trim().toLowerCase();
    if (form && (tag === 'input' || tag === 'textarea' || tag === 'select')) {
      if (type === 'password' || type === 'search') form.purpose += ' login';
      else if (type === 'submit') form.purpose += ' ' + (get('value') ?? '');
      else if (
        !/^(?:hidden|reset|image|button)$/.test(type ?? '') &&
        get('readonly') === undefined &&
        get('form') === undefined
      )
        form.controls.push({ el: node, label });
    }
    let text = '';
    for (const child of node.childNodes) {
      const chunk = visit(child, level + 1, form, label);
      if (text.length < 1024 && chunk) text = (text + ' ' + chunk).slice(0, 1024);
    }
    if (tag === 'label') labels.set(get('for') ?? node, text);
    if (tag === 'title' || tag === 'h1') page += ' ' + text;
    if (form && /^(?:button|legend|h[1-4])$/.test(tag)) form.purpose += ' ' + text;
    if (form && tag === 'form') form.text = words(text);
    return tag === 'textarea' || tag === 'select' ? '' : text;
  }
  for (const child of doc.childNodes) visit(child, 1);
  const candidates = forms.filter(
    (f) =>
      f.controls.length &&
      !/\b(?:news ?letter|subscribe|sign in|log ?in|search|contact us)\b/.test(words(f.purpose)),
  );
  const explicit = candidates.filter((f) => booking.test(words(f.purpose)));
  const matches = explicit.length ? explicit : booking.test(words(page)) ? candidates : [];
  if (matches.length !== 1) return fallback;
  const form = matches[0];
  const required = new Set<string>();
  const review = new Set<string>();
  let other = false;
  for (const { el, label } of form.controls) {
    const get = (key: string) => attr(el, key);
    const type = get('type')?.trim().toLowerCase();
    const hint = words(
      [
        get('name'),
        get('id'),
        get('autocomplete'),
        get('aria-label'),
        get('placeholder'),
        labels.get(get('id') ?? el),
        label && labels.get(label),
      ].join(' '),
    );
    const consent = type === 'checkbox' || type === 'radio';
    if (consent && sms.test(hint)) review.add('text opt-in');
    if (consent && terms.test(hint)) review.add('terms');
    if (get('required') === undefined && get('aria-required')?.toLowerCase() !== 'true') continue;
    if (consent && (sms.test(hint) || terms.test(hint))) continue;
    const name =
      fields.find(([pattern]) => pattern.test(type ?? ''))?.[1] ??
      fields.find(([pattern]) => pattern.test(hint))?.[1];
    if (name) required.add(name);
    else other = true;
  }
  if (sms.test(form.text)) review.add('text opt-in');
  if (terms.test(form.text)) review.add('terms');
  if (!required.size && !review.size) return fallback;
  const details = required.size ? 'The form asks for your ' + list.format(required) + '. ' : '';
  const consent = review.size ? 'Check the ' + list.format(review) + ' there. ' : '';
  return (
    details +
    (other ? 'There are other required fields too. ' : '') +
    consent +
    'Finish on the original page. I haven’t submitted anything.'
  );
}

export async function inspectBookingPage(url: URL, transport = documentHtml): Promise<string> {
  try {
    const checked = publicPage(url.href);
    if (!checked) return fallback;
    return handoff(await transport(checked, undefined, AbortSignal.timeout(8000)), checked);
  } catch {
    return fallback;
  }
}
