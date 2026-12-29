import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Page, Route } from 'playwright';
import { Temporal } from '@js-temporal/polyfill';
import type { AgentRequest, AgentSelection, AgentForm, AgentContact, AgentPost } from './agent-types';
import { confirmation, type ConciergeVenue } from './concierge-browser';
import { validFormURL, validFormValue } from './request-form';
import { suspicious } from './hugo-safety';
import type { SalonReceipt } from './salon-types';
import { appointmentInstant } from './appointment-plan';
import { localZone } from '../zone';
import { agentPage, visitLab } from './agent-policy';

type Field = AgentForm['fields'][number];
type ContactInput = Field | 'first' | 'last';
type Input = { name: string; type: string; value: string; label: string; hint: string; required: boolean };
const samples: Record<ContactInput, string> = {
  first: 'Casey',
  last: 'Sample',
  name: 'Casey Sample',
  phone: '+12025550102',
  email: 'guest@example.com',
};
const normalize = (s: string) =>
  s.normalize('NFKC').toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim();
const words = (s: string) =>
  normalize(s)
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
const has = (text: string, term: string) =>
  !!words(term) && (' ' + words(text) + ' ').includes(' ' + words(term) + ' ');
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Unverified booking form');
}

// This runs in the remote browser. Never pass profile details into the page.
// Exclude hidden policies, submitter overrides, alternate fields and competing actions.
function observe() {
  const form = document.forms[0];
  if (
    !form ||
    document.forms.length !== 1 ||
    form.method !== 'post' ||
    form.enctype !== 'application/x-www-form-urlencoded' ||
    !form.getAttribute('action') ||
    form.elements.length > 18 ||
    document.querySelector(
      'base,iframe,object,embed,[target],[form],[formaction],[formmethod],[formenctype],[formtarget],[novalidate],[formnovalidate],[contenteditable],input[type=password],input[type=checkbox],[popover],details:not([open]),dialog:not([open])',
    )
  )
    return;
  const inputs: Input[] = [];
  let cta = '';
  for (const el of form.elements) {
    if (el instanceof HTMLFieldSetElement) continue;
    if (
      !(el instanceof HTMLInputElement || el instanceof HTMLButtonElement) ||
      el.matches(':disabled,[readonly],[multiple],[list],[pattern],[maxlength],[minlength]') ||
      el.closest('[aria-disabled=true]')
    )
      return;
    if (el.type !== 'hidden') {
      const rect = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      if (
        css.clipPath !== 'none' ||
        css.clip !== 'auto' ||
        css.pointerEvents === 'none' ||
        rect.width < 2 ||
        rect.height < 2 ||
        rect.right <= 0 ||
        rect.left >= innerWidth ||
        rect.bottom <= 0 ||
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
        el.closest('[hidden],[inert],[aria-hidden=true]')
      )
        return;
    }
    if (el.type === 'submit') {
      if (cta || el.name) return;
      cta = (el instanceof HTMLInputElement ? el.value : el.innerText).trim();
      if (!cta || (el.ariaLabel && el.ariaLabel !== cta)) return;
    } else {
      if (!(el instanceof HTMLInputElement) || (el.labels && el.labels.length > 1)) return;
      const label = el.labels?.[0]?.innerText.trim() || el.ariaLabel || el.placeholder;
      if (el.ariaLabel && label !== el.ariaLabel) return;
      inputs.push({
        name: el.name,
        type: el.type,
        value: el.value,
        label,
        hint: el.autocomplete,
        required: el.required,
      });
    }
  }
  const times = Array.from(document.querySelectorAll('time[datetime]'), (el) => el.getAttribute('datetime'));
  // Also inspect collapsed copy. Never include a script's contents or send it to the model.
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const n of copy.querySelectorAll('script,style')) n.remove();
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? '');
  const text = document.body.innerText;
  if (text.length > 3000 || (copy.textContent?.length ?? 0) > 5000) return;
  return { url: location.href, action: form.action, cta, inputs, text, times, all: parts.join(' ') };
}

const contactKeys: Record<ContactInput, RegExp> = {
  first: /^(?:guest|client|customer|contact)?(?:first|given)name$/,
  last: /^(?:guest|client|customer|contact)?(?:last|family|sur)name$/,
  name: /^(?:full|guest|guestfull|customer|client|contact|attendee|your|yourfull)?name$/,
  phone: /^(?:guest|customer|client|contact|your)?(?:phone|tel|mobile|cell|telephone)(?:number)?$/,
  email: /^(?:guest|customer|client|contact|your)?email(?:address)?$/,
};
function contactField(input: Input): ContactInput {
  const key = input.name.toLowerCase().replace(/[_-]/g, '');
  const label = words(input.label)
    .replace(/\brequired\b/g, '')
    .replaceAll(' ', '');
  const keys = Object.keys(contactKeys) as ContactInput[];
  // Some booking tools assign sequential IDs. Both the label and native
  // autocomplete token must agree before inferring one of these fields.
  const opaque = /^(?:q|input|field|question)\d{1,6}$/.test(key);
  const field = keys.find((f) => contactKeys[f].test(opaque ? label : key));
  check(field && (!label || contactKeys[field].test(label)));
  const expected = field === 'phone' ? 'tel' : field === 'email' ? 'email' : 'text';
  check(input.type === 'text' || input.type === expected);
  const hint = { first: 'given-name', last: 'family-name', name: 'name', phone: 'tel', email: 'email' }[
    field
  ];
  check(input.hint === hint || (!opaque && ['', 'off', 'on'].includes(input.hint)));
  return field;
}

function terms(raw: string) {
  const text = normalize(raw);
  const remaining = text
    .replace(/\bno (?:fees?|deposits?|prepayments?)(?: required)?\b/g, ' ')
    .replace(/\bpay (?:in person|on arrival|at (?:the )?(?:venue|shop|studio|restaurant|salon))\b/g, ' ');
  check(
    !/\b(?:terms?|conditions?|agree\w*|consent|waiver|policy|sign ?in|log ?in|login|password|verification|codes?|captcha|subscribe\w*|marketing|sms|reminders?|fees?|deposit\w*|credit|debit|cards?|pay\w*|prepay\w*|charges?|charged|dues?|penalt\w*|cancel\w*|refund\w*|no[- ]?show|gratuity|tax\w*|minimum|plus|estimated|starting|additional|each|per|order|purchase|cart|memberships?|only if|unless|recurr\w*|if|unavailable|wait[- ]?list|sold out)\b|[%€£¥]/i.test(
      remaining,
    ),
  );
}

function verifyCopy(text: string, r: AgentRequest, s: AgentSelection) {
  check(!suspicious(text) && has(text, r.name) && has(text, r.area) && has(text, r.service));
  check(!s.staff || has(text, s.staff));
  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(mins?|minutes?|hrs?|hours?)\b/gi))
    check(+m[1] * (/^h/i.test(m[2]) ? 60 : 1) === r.durationMinutes);
  check(!/\b(?:utc|gmt|[pecm][ds]t|tomorrow|today|yesterday)\b/i.test(text));
  for (const match of text.matchAll(
    /\b(?:with\s+|(?:provider|staff|stylist|instructor|barber|therapist)\s*:\s*)/gi,
  ))
    check(
      s.staff &&
        (' ' + words(text.slice(match.index + match[0].length)) + ' ').startsWith(' ' + words(s.staff) + ' '),
    );
  for (const match of text.matchAll(/\b(?:service|appointment type)\s*:\s*/gi))
    check(
      (' ' + words(text.slice(match.index + match[0].length)) + ' ').startsWith(' ' + words(r.service) + ' '),
    );
  const party = [
    ...text.matchAll(/\b(?:party(?: of| size)?|table for|guests)[: ]+(\d+)\b|\b(\d+) (?:guests?|people)\b/gi),
  ];
  check(r.party ? party.length > 0 && party.every((m) => Number(m[1] ?? m[2]) === r.party) : !party.length);
  const instant = Temporal.Instant.from(s.start);
  const zone = localZone(r.timeZone, s.start);
  const local = instant.toZonedDateTimeISO(zone);
  const date = local.toPlainDate().toString();
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' });
  check(appointmentInstant(date, time, r.timeZone) === s.start);
  const dates = [
    ...text.matchAll(
      /\b(?:\d{4}-\d\d-\d\d|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:,? \d{4})?)\b/gi,
    ),
  ];
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' })
    .format(instant.epochMilliseconds)
    .toLowerCase();
  for (const stated of text.matchAll(
    /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi,
  ))
    check(stated[0].slice(0, 3).toLowerCase() === weekday);
  const allowed = [date];
  for (const month of ['short', 'long'] as const)
    for (const year of [undefined, 'numeric'] as const)
      allowed.push(
        new Intl.DateTimeFormat('en-US', { timeZone: zone, month, day: 'numeric', year }).format(
          instant.epochMilliseconds,
        ),
      );
  check(dates.length > 0 && dates.every((d) => allowed.some((a) => words(a) === words(d[0]))));
  const times = [
    ...text.matchAll(/\b(?:(\d{1,2})(?::([0-5]\d))?\s*([ap]m)\b|([01]\d|2[0-3]):([0-5]\d)\b)/gi),
  ];
  check(times.length === 1);
  const [, h, m, ap, h24, m24] = times[0];
  if (ap) check(+h >= 1 && +h <= 12);
  check(
    local.hour === (ap ? (+h % 12) + (/pm/i.test(ap) ? 12 : 0) : +h24) &&
      local.minute === Number(m ?? m24 ?? 0),
  );
  check(Number.isSafeInteger(s.priceCents) && s.priceCents >= 0 && s.priceCents <= 100000);
  const prices = /(?<![-\d])(?:(CAD|USD)\s*)?\$\s*(\d{1,4})(?:\.(\d\d))?(?!\d|[.,]\d)(?:\s*(CAD|USD)\b)?/gi;
  const amounts = [...text.matchAll(prices)];
  check(!/\p{Sc}|\b(?:cad|usd|gbp|eur|dollars?|cents?)\b/iu.test(text.replace(prices, '')));
  const free = /\bfree (?:reservation|of charge|appointment|class|admission)\b/i.test(text);
  check(!free || !s.priceCents);
  check(amounts.length || (free && !s.priceCents));
  for (const [, a, n, c, b] of amounts) {
    check([a, b].every((unit) => !unit || unit.toUpperCase() === r.currency));
    check(+n * 100 + Number(c ?? 0) === s.priceCents);
  }
  check(
    /\bno (?:deposits?|prepayments?)\b/i.test(text) &&
      /\b(?:no fees?|pay (?:at|in person|on arrival))\b/i.test(text),
  );
  terms(text);
  return { date, time };
}

async function inspect(page: Page, r: AgentRequest, s: AgentSelection, filled = false) {
  const view = await page.evaluate(observe);
  check(view && view.url === page.url() && validFormURL(view.action) && validFormURL(r.url));
  const root = new URL(r.url),
    current = new URL(view.url),
    url = new URL(view.action);
  check(agentPage(root, r) && agentPage(current, r) && agentPage(new URL('./', url), r));
  check(/\/(?:book|reserve|confirm|reservations?|appointments?|bookings?)\/?$/i.test(url.pathname));
  check(
    /^(?:book|reserve|confirm|schedule)(?: (?:this |my |the |your )?(?:reservation|appointment|booking|table|spot|visit|class)| now)?$/i.test(
      normalize(view.cta),
    ),
  );
  const at = Date.parse(s.start);
  check((r.service.toLowerCase() === 'table') === !!r.party);
  if (r.party) check(Number.isInteger(r.party) && r.party >= 1 && r.party <= 30);
  check(at > Date.now() && at >= Date.parse(r.window.from) && at < Date.parse(r.window.until));
  check(view.times.every((t) => t && Date.parse(t) === at));
  if (!r.url.startsWith(visitLab))
    check(!/\b(?:demo|practice|simulated|sandbox|test only|fictional)\b/i.test(view.text));
  const { date, time } = verifyCopy(view.text, r, s);
  // A second set of hidden prices, dates, or policy terms cannot override
  // what the person was offered, even on a CSS-driven page.
  if (normalize(view.all) !== normalize(view.text)) verifyCopy(view.all, r, s);
  const hidden = new Set<string>();
  const controls = new Map<ContactInput, string>();
  const body = new URLSearchParams();
  for (const input of view.inputs) {
    check(/^[a-z][\w-]{0,51}$/i.test(input.name) && !body.has(input.name));
    const key = input.name.toLowerCase().replace(/[_-]/g, '');
    if (input.type === 'hidden') {
      let role: string;
      if (/^(?:service|appointmenttype|servicename)$/.test(key)) {
        role = 'service';
        check(normalize(input.value) === normalize(r.service));
      } else if (/^(?:staff|provider|stylist|barber)$/.test(key)) {
        role = 'staff';
        check(s.staff && normalize(input.value) === normalize(s.staff));
      } else if (/^(?:partysize|party|guests|guestcount|covers)$/.test(key)) {
        role = 'party';
        check(r.party && input.value === String(r.party));
      } else if (/^(?:date|day|appointmentdate|reservationdate)$/.test(key)) {
        role = 'date';
        check(input.value === date);
      } else if (
        /^(?:slot|slotid|start|time|appointmenttime|starttime|appointmentstart|datetime|startsAt)$/i.test(key)
      ) {
        role = 'slot';
        if (input.value === time) role = 'time';
        else
          check(
            /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(input.value) &&
              Date.parse(input.value) === at,
          );
      } else if (/^(?:price|amount|total)cents$/.test(key)) {
        role = 'price';
        check(input.value === String(s.priceCents));
      } else {
        role = 'currency';
        check(key === 'currency' && input.value === r.currency);
      }
      check(!hidden.has(role));
      hidden.add(role);
    } else {
      const field = contactField(input);
      check(!controls.has(field) && input.required && input.value === (filled ? samples[field] : ''));
      controls.set(field, input.name);
      // Compare the identical form before and after the browser rehearsal.
      input.value = '';
    }
    body.append(input.name, input.value);
  }
  check(
    (hidden.has('slot') && !hidden.has('time')) ||
      (hidden.has('date') && hidden.has('time') && !hidden.has('slot')),
  );
  check(hidden.has('party') === !!r.party);
  const split = controls.has('first') || controls.has('last');
  check(
    split ? !controls.has('name') && controls.has('first') && controls.has('last') : controls.has('name'),
  );
  check(controls.has('phone') || controls.has('email'));
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        r.url,
        r.prefix,
        r.name,
        r.area,
        r.service,
        r.timeZone,
        r.durationMinutes,
        r.currency,
        r.window.from,
        r.window.until,
        r.party,
        s.start,
        s.priceCents,
        s.staff,
        view,
      ]),
    )
    .digest('hex');
  const form: AgentForm = {
    action: view.action,
    fields: (['name', 'phone', 'email'] as const).filter((f) => f === 'name' || controls.has(f)),
    fingerprint,
  };
  return { form, controls, body };
}

export async function inspectBooking(
  page: Page,
  request: AgentRequest,
  selection: AgentSelection,
): Promise<AgentForm | undefined> {
  try {
    return (await inspect(page, request, selection)).form;
  } catch {
    return;
  }
}

// Allow the browser to perform native validation and build a real form
// submission. Every request during the rehearsal is intercepted. The server
// compares the exact controls and rebuilds the POST from its own copy.
async function rehearse(
  page: Page,
  r: AgentRequest,
  s: AgentSelection,
  expected: AgentForm,
  controls: Map<ContactInput, string>,
  body: URLSearchParams,
) {
  const synthetic = Array.from(controls, ([field, key]) => [key, samples[field]] as const);
  for (const [key, value] of synthetic) body.set(key, value);
  let requests = 0;
  const result = Promise.withResolvers<boolean>();
  const route = async (r: Route) => {
    const request = r.request();
    // Headed Chromium can request a favicon or a late image as a field
    // changes. Block these like the read-only context. A second submission,
    // fetch or navigation still invalidates the entire rehearsal.
    if (
      request.method() === 'GET' &&
      !request.isNavigationRequest() &&
      ['image', 'font', 'media', 'manifest', 'other'].includes(request.resourceType())
    )
      return r.abort().catch(() => {});
    requests++;
    let ok = false;
    try {
      ok =
        requests === 1 &&
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        request.method() === 'POST' &&
        request.url() === expected.action &&
        /^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers()['content-type'] ?? '') &&
        request.postData() === body.toString();
      // A local 204 keeps even a rejected navigation on the same page.
      await r.fulfill({ status: 204 });
      result.resolve(ok);
    } catch {
      result.resolve(false);
    }
  };
  await page.route('**/*', route);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await page.evaluate((values) => {
      const form = document.forms[0];
      for (const [name, value] of values) {
        const input = form.elements.namedItem(name);
        if (!(input instanceof HTMLInputElement)) throw Error();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (!form.checkValidity()) throw Error();
    }, synthetic);
    check(isDeepStrictEqual((await inspect(page, r, s, true)).form, expected));
    timer = setTimeout(() => result.resolve(false), 2800);
    // Resolve and hit-test the current submit control on the browser side.
    // Never click through an overlay or reuse a handle from an old render.
    await page.evaluate(() => {
      const form = document.forms[0];
      const button = form?.querySelector<HTMLButtonElement | HTMLInputElement>(
        ':is(button:not([type]),button[type="submit"],input[type="submit"])',
      );
      if (!button || button.form !== form || button.type !== 'submit' || button.disabled) throw Error();
      button.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!hit || !button.contains(hit)) throw Error();
      button.click();
    });
    check((await result.promise) && requests === 1);
    check(isDeepStrictEqual((await inspect(page, r, s, true)).form, expected) && requests === 1);
  } finally {
    clearTimeout(timer);
    await page.unroute('**/*', route);
  }
}

export async function submitBooking(
  page: Page,
  r: AgentRequest,
  s: AgentSelection,
  expected: AgentForm,
  contact: AgentContact,
  before: () => Promise<boolean>,
  post: AgentPost,
  phase?: (stage: 'form' | 'rehearsal' | 'contact' | 'approval' | 'receipt') => void,
): Promise<SalonReceipt> {
  let dispatched = false;
  try {
    phase?.('form');
    const { form, controls, body } = await inspect(page, r, s);
    check(isDeepStrictEqual(form, expected));
    for (const field of form.fields) {
      const value = contact[field];
      check(value && validFormValue(field, value) && (field !== 'phone' || /^\+1\d{10}$/.test(value)));
    }
    phase?.('rehearsal');
    await rehearse(page, r, s, expected, controls, body);
    phase?.('contact');
    const parts = contact.name.split(' ');
    if (controls.has('first'))
      check(parts.length === 2 && parts.every((part) => validFormValue('name', part)));
    for (const [field, key] of controls)
      body.set(key, field === 'first' ? parts[0] : field === 'last' ? parts[1] : contact[field]!);
    const destination = new URL(form.action);
    const payload = body.toString();
    // No page operations or model calls after the durable approval claim.
    phase?.('approval');
    check((await before()) && Date.parse(s.start) > Date.now());
    dispatched = true;
    phase?.('receipt');
    const html = await post(destination, payload);
    check(Buffer.byteLength(html) <= 128 * 1024);
    const venue: ConciergeVenue = {
      id: 'agent',
      name: r.name,
      area: r.area,
      service: r.service,
      staff: s.staff,
      url: r.url,
      timeZone: r.timeZone,
      currency: r.currency,
      durationMinutes: r.durationMinutes ?? 0,
    };
    const reference = confirmation(
      html,
      venue,
      { id: form.fingerprint, start: s.start, priceCents: s.priceCents },
      r.party,
      { name: contact.name, phone: controls.has('phone') ? contact.phone! : '' },
    );
    for (const match of html.matchAll(/[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi))
      check(controls.has('email') && match[0].toLowerCase() === contact.email?.toLowerCase());
    return { status: 'confirmed', reference };
  } catch {
    // The merchant may have committed even if the receipt could not be read.
    return { status: dispatched ? 'uncertain' : 'failed' };
  }
}
