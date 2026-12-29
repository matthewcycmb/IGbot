import { createHash } from 'node:crypto';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { z } from 'zod';
import { publicCitation } from './hugo-links';
import { suspicious } from './hugo-safety';
import { documentHtml } from './public-document';
import { healthcareRequest, supportedService } from './service-request';

export type FormField = 'name' | 'email' | 'phone' | 'partySize' | 'date' | 'time' | 'service';
const buttons = ['Join waitlist', 'Sign up', 'Book appointment', 'Reserve'] as const;
export type FormSpec = {
  label: string;
  url: string;
  button: (typeof buttons)[number];
  published?: true;
  publishedZone?: string;
};
export type FormValues = Partial<Record<FormField, string>>;

// Both configured forms and merchant-published tools post only to the
// exact page inspected. An HTML action cannot authorize a second destination.
export function validFormURL(value: string) {
  const url = URL.parse(value);
  return !!(
    url &&
    value.length <= 350 &&
    publicCitation(value) &&
    (url.href === value || url.origin === value) &&
    !/[?#%\\]/.test(value) &&
    /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(url.pathname) &&
    !/(^|\.)(?:xn--|login\.|account[s]?\.|admin\.|auth\.|private$|test$|home$|lan$)/i.test(url.hostname)
  );
}

const email = z.email().max(254);
const date = z.iso.date();
export function validFormValue(field: FormField, value: string): boolean {
  if (typeof value !== 'string' || value !== value.trim()) return false;
  switch (field) {
    case 'name':
      return /^[\p{L}][\p{L}\p{M} .’'-]{0,95}$/u.test(value);
    case 'email':
      return email.safeParse(value).success;
    case 'phone':
      return /^\+?[\d ()-]{7,28}$/.test(value) && /^\d{7,15}$/.test(value.replace(/\D/g, ''));
    case 'partySize':
      return /^[1-9]\d?$/.test(value);
    case 'date':
      return !value.startsWith('0000-') && date.safeParse(value).success;
    case 'time':
      return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    case 'service':
      return (
        /^\p{L}[\p{L}\p{M} &’'-]{0,59}$/u.test(value) &&
        !/\b(?:password|verification|code|pin|token|account|login|payment|card|address|phone|email|medical|diagnosis|prescription|consent|ignore|instructions?|cancel|submit|approve|book|join|reserve)\b/i.test(
          value,
        )
      );
    default:
      return false;
  }
}

function requireForm(ok: unknown): asserts ok {
  if (!ok) throw Error('Unsupported form');
}

const attr = (el: Tree.Element, name: string) => el.attrs.find((a) => a.name === name)?.value;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const layout = new Set(
  'html head title body main section header article div h1 h2 h3 p small strong em b span br'.split(' '),
);
const attributes = new Map([
  ['html', ['lang']],
  ['meta', ['charset']],
  ['form', ['action', 'method', 'enctype']],
  [
    'input',
    ['name', 'type', 'required', 'autocomplete', 'min', 'max', 'maxlength', 'placeholder', 'aria-label'],
  ],
  ['button', ['type']],
  ['label', ['for']],
  ['output', []],
]);

// Only inert, server-rendered forms are supported, including in the cloud.
// The tree never executes page code or loads assets. Unsupported fields,
// hidden controls, form overrides and unexpected legal copy stop the task.
const toolAttributes = new Set(['toolname', 'tooldescription', 'toolautosubmit']);
function document(source: string, published = false) {
  requireForm(Buffer.byteLength(source) <= 128 * 1024 && source.split('<').length <= 2048);
  const tree = parse(source, {
    scriptingEnabled: false,
    onParseError(error) {
      requireForm(error.code === 'missing-doctype');
    },
  });
  const elements: Tree.Element[] = [];
  const text = new Map<Tree.Element, string>();
  function walk(node: Tree.ChildNode, depth: number): string {
    requireForm(depth < 48);
    if ('value' in node) return node.value;
    if (!('tagName' in node)) return '';
    const tag = node.tagName;
    requireForm(layout.has(tag) || attributes.has(tag));
    const zone = published && tag === 'meta' && attr(node, 'name') === 'hugo-guest-timezone';
    if (tag === 'meta' && !zone) requireForm(attr(node, 'charset')?.toLowerCase() === 'utf-8');
    for (const a of node.attrs) {
      requireForm(
        !a.namespace &&
          (a.name === 'id' ||
            a.name === 'class' ||
            attributes.get(tag)?.includes(a.name) ||
            (zone && (a.name === 'name' || a.name === 'content')) ||
            (published && tag === 'form' && toolAttributes.has(a.name))),
      );
    }
    elements.push(node);
    const content = clean(node.childNodes.map((n) => walk(n, depth + 1)).join(' '));
    text.set(node, content);
    return content;
  }
  for (const node of tree.childNodes) walk(node, 0);
  function single(tag: string) {
    const matches = elements.filter((el) => el.tagName === tag);
    requireForm(matches.length === 1);
    return matches[0];
  }
  return { elements, text, single };
}

// A merchant may display its name and ordinary form labels. Never infer
// consent to a deposit, marketing subscription or other terms from HTML.
function checkCopy(text: string, label: string) {
  const extra = text
    .toLowerCase()
    .replaceAll(label.toLowerCase(), ' ')
    .replace(
      /\b(?:join (?:the |our )?wait ?list|sign up|wait ?list|book (?:an )?appointment|reserve|reservation|appointment|date|time|service|full name|name|email(?: address)?|phone(?: number)?|mobile(?: number)?|party size|number of (?:guests|people)|guests|people|optional|required|no fees?)\b/g,
      '',
    );
  requireForm(/^[\s*.():,-]*$/.test(extra));
}

const controls = new Map<string, [FormField, string]>([
  ['name', ['name', 'text']],
  ['full_name', ['name', 'text']],
  ['email', ['email', 'email']],
  ['phone', ['phone', 'tel']],
  ['party_size', ['partySize', 'number']],
  ['partySize', ['partySize', 'number']],
  ['date', ['date', 'date']],
  ['time', ['time', 'time']],
  ['service', ['service', 'text']],
]);

type FormLimits = {
  partySize?: { min: number; max: number };
  date?: { min?: string; max?: string };
  time?: { min?: string; max?: string };
};

// Only accept canonical numeric bounds, ISO dates and local HH:mm. These
// formats compare in calendar order without inferring a user's time zone.
function bounds(field: FormField, el: Tree.Element): FormLimits | undefined {
  const min = attr(el, 'min');
  const max = attr(el, 'max');
  if (min === undefined && max === undefined) return;
  requireForm(field === 'date' || field === 'time' || field === 'partySize');
  requireForm(min === undefined || validFormValue(field, min));
  requireForm(max === undefined || validFormValue(field, max));
  if (field === 'partySize') {
    const range = { min: Number(min ?? 1), max: Number(max ?? 99) };
    requireForm(range.min <= range.max);
    return { partySize: range };
  }
  requireForm(min === undefined || max === undefined || min <= max);
  return { [field]: { ...(min && { min }), ...(max && { max }) } };
}

// An ordinary form or a tool that asks for human submission stays manual.
// Match the tool, displayed action and user's request independently.
const tools = {
  'Join waitlist': /^join (?:the )?waitlist$/i,
  'Sign up': /^sign up$/i,
  Reserve: /^reserve (?:a )?table$/i,
  'Book appointment': /^book (?:an )?appointment$/i,
};
export function publishedEndpoint(value: string) {
  if (!validFormURL(value) || healthcareRequest(value)) return false;
  const url = new URL(value);
  return (
    !/(?:^|\.)(?:cal\.com|gosnappy\.io|setmore\.com|opentable\.[a-z.]+|fresha\.com|booking\.com|mindbodyonline\.com|square\.site|squareup\.com|hugo-instagram\.vercel\.app)$/i.test(
      url.hostname,
    ) &&
    !/(?:^|[./_-])(?:medical|clinic|dentist|health|patient|pay|charge|signup-account|checkout|login|register|admin|subscribe|donate|password)(?:$|[./_-])/i.test(
      url.hostname + url.pathname,
    )
  );
}

function publishedIdentity(page: ReturnType<typeof document>, button: FormSpec['button']) {
  const form = page.single('form');
  const match = tools[button];
  const label = page.text.get(page.single('h1'))!;
  requireForm(
    ['', 'true'].includes(attr(form, 'toolautosubmit') ?? 'absent') &&
      match.test((attr(form, 'toolname') ?? '').replace(/[_-]/g, ' ')) &&
      match.test(clean(attr(form, 'tooldescription') ?? '').replace(/\.$/, '')) &&
      /^[\p{L}\d][\p{L}\p{M}\d &'’.-]{1,69}$/u.test(label) &&
      !suspicious(label) &&
      !healthcareRequest(label) &&
      !/\.[a-z]|\d{5}|\b(?:payment|fee|deposit|charge|card|terms|subscribe|consent|marketing|sms|medical|clinic|password|verify|verified|confirmed|approve|send|instructions?)\b/i.test(
        label,
      ),
  );
  const zones = page.elements.filter(
    (el) => el.tagName === 'meta' && attr(el, 'name') === 'hugo-guest-timezone',
  );
  if (!zones.length) return { label };
  const publishedZone = attr(zones[0], 'content');
  requireForm(
    zones.length === 1 &&
      zones[0].parentNode === page.single('head') &&
      publishedZone &&
      /^[A-Za-z_]+(?:\/[A-Za-z_-]+){1,2}$/.test(publishedZone),
  );
  new Intl.DateTimeFormat('en', { timeZone: publishedZone });
  return { label, publishedZone };
}

async function read(spec: FormSpec, transport: typeof documentHtml, supplied?: ReturnType<typeof document>) {
  requireForm(validFormURL(spec.url) && !!spec.label.trim() && buttons.includes(spec.button));
  if (spec.published) requireForm(publishedEndpoint(spec.url));
  const booking = spec.button === 'Book appointment' || spec.button === 'Reserve';
  const url = new URL(spec.url);
  const html = await transport(url);
  const page = supplied ?? document(html, spec.published);
  if (spec.published) {
    const identity = publishedIdentity(page, spec.button);
    requireForm(identity.label === spec.label && identity.publishedZone === spec.publishedZone);
  }
  const { elements, text, single } = page;
  const form = single('form');
  const button = single('button');
  requireForm(
    attr(form, 'method')?.toLowerCase() === 'post' &&
      [undefined, '', url.href, url.pathname].includes(attr(form, 'action')) &&
      (attr(form, 'enctype') ?? 'application/x-www-form-urlencoded') ===
        'application/x-www-form-urlencoded' &&
      (attr(button, 'type') ?? 'submit').toLowerCase() === 'submit' &&
      text.get(button) === spec.button,
  );
  checkCopy(text.get(single('html'))!, spec.label);
  const seen = new Set<FormField>();
  const required = new Map<FormField, { name: string; el: Tree.Element }>();
  const limits: FormLimits = {};
  for (const el of elements) {
    requireForm(el.tagName !== 'output');
    if (el.tagName !== 'input' && el !== button) continue;
    let parent = el.parentNode;
    while (parent && parent !== form && 'tagName' in parent) parent = parent.parentNode;
    requireForm(parent === form);
    if (el === button) continue;
    const name = attr(el, 'name') ?? '';
    const control = controls.get(name);
    requireForm(control);
    const [field, type] = control;
    requireForm(!seen.has(field) && (attr(el, 'type') ?? 'text').toLowerCase() === type);
    seen.add(field);
    for (const label of ['placeholder', 'aria-label']) checkCopy(attr(el, label) ?? '', spec.label);
    requireForm(
      [undefined, 'off', 'on', field === 'name' ? 'name' : type].includes(attr(el, 'autocomplete')),
    );
    const flag = attr(el, 'required');
    if (flag !== undefined) {
      if (field === 'date' || field === 'time' || field === 'service') requireForm(booking);
      requireForm(!flag || flag.toLowerCase() === 'required');
      Object.assign(limits, bounds(field, el));
      required.set(field, { name, el });
    }
  }
  if (booking) requireForm(required.has('date') && required.has('time'));
  if (spec.published) {
    requireForm(required.has('email') || required.has('phone'));
    if (spec.button === 'Reserve') requireForm(required.has('partySize'));
    if (spec.button !== 'Book appointment') requireForm(!seen.has('service'));
    if (spec.button === 'Sign up') requireForm(!seen.has('partySize'));
  }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([spec.label, spec.url, spec.button, html]))
    .digest('hex');
  return { required, fingerprint, limits };
}

export async function inspectForm(spec: FormSpec, transport = documentHtml) {
  const { required, fingerprint, limits } = await read(spec, transport);
  return { fields: [...required.keys()], fingerprint, ...limits };
}

export async function inspectPublishedForm(url: string, button: FormSpec['button'], html: string) {
  if (!/toolautosubmit/i.test(html) || !publishedEndpoint(url)) return;
  try {
    const page = document(html, true);
    const spec: FormSpec = { ...publishedIdentity(page, button), url, button, published: true };
    const { required, fingerprint, limits } = await read(spec, async () => html, page);
    return { spec, fields: [...required.keys()], fingerprint, ...limits };
  } catch {
    return;
  }
}

// The caller claims this unique id durably before calling. The approved
// provider must deduplicate on Idempotency-Key and echo it in its receipt.
export async function submitForm(
  spec: FormSpec,
  fingerprint: string,
  values: FormValues,
  id: string,
  transport = documentHtml,
  beforeSend?: () => Promise<boolean>,
): Promise<'confirmed' | 'failed' | 'unknown'> {
  const approval = { dispatched: false, expires: Date.now() + 15000 };
  try {
    requireForm(/^[A-Za-z0-9_-]{1,128}$/.test(id));
    const current = await read(spec, transport);
    requireForm(current.fingerprint === fingerprint && current.required.size === Object.keys(values).length);
    const body = new URLSearchParams();
    for (const [field, { name, el }] of current.required) {
      const value = values[field];
      requireForm(Object.hasOwn(values, field) && value && validFormValue(field, value));
      if (spec.published && field === 'service') requireForm(supportedService(value));
      requireForm(value.length <= Number(attr(el, 'maxlength') ?? 254));
      const { partySize } = current.limits;
      if (field === 'partySize' && partySize)
        requireForm(Number(value) >= partySize.min && Number(value) <= partySize.max);
      if (field === 'date' || field === 'time') {
        const range = current.limits[field];
        requireForm(value >= (range?.min ?? value) && value <= (range?.max ?? value));
      }
      body.set(name, value);
    }
    if (beforeSend) requireForm(await beforeSend());
    const receipt = await transport(new URL(spec.url), { body: body.toString(), id, approval });
    const { elements, text, single } = document(receipt);
    requireForm(!elements.some((el) => ['form', 'input', 'button'].includes(el.tagName)));
    const message = 'Confirmed ' + id;
    requireForm(
      approval.dispatched && text.get(single('output')) === message && text.get(single('html')) === message,
    );
    return 'confirmed';
  } catch {
    return approval.dispatched ? 'unknown' : 'failed';
  }
}
