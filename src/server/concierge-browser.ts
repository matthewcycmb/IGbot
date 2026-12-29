import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Temporal } from '@js-temporal/polyfill';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type { Page } from 'playwright';
import { z } from 'zod';
import { localZone } from '../zone';
import { appointmentInstant } from './appointment-plan';
import { documentHtml } from './public-document';
import { validFormURL, validFormValue } from './request-form';
import { bookingReference } from './salon-types';
import { BrowserCapacityError, tableBrowser } from './table-browser';
import type { SalonContact, SalonReceipt, SalonSlot, SalonWindow } from './salon-types';

// The operator approves a service, its starting page and either a fixed
// POST destination or discovery of a same-origin native guest booking form.
// No selectors, field names or browsing instructions come from chat or a model.
const label = z
  .string()
  .min(2)
  .max(80)
  .regex(/^[\p{L}\d][\p{L}\p{M}\d &'’.-]+$/u);
const endpoint = z.string().refine((value) => validFormURL(value) && new URL(value).href === value);
export const merchant = z
  .strictObject({
    id: z.string().regex(/^[\w-]{1,64}$/),
    name: label,
    area: label,
    service: label,
    staff: label.optional(),
    url: endpoint,
    submitUrl: endpoint.optional(),
    navigate: z.boolean().optional(),
    discoverSubmit: z.boolean().optional(),
    formTool: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    durationMinutes: z.int().min(5).max(480),
    currency: z.enum(['CAD', 'USD']),
    timeZone: z
      .string()
      .max(64)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .refine((v) =>
    v.discoverSubmit
      ? v.navigate === true && !v.submitUrl
      : v.submitUrl
        ? URL.parse(v.submitUrl)?.origin === URL.parse(v.url)?.origin
        : !v.navigate,
  );
export type ConciergeVenue = z.infer<typeof merchant>;

export function conciergeVenues(): ConciergeVenue[] {
  if (
    process.env.HUGO_CONCIERGE !== '1' ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    !process.env.HUGO_CONCIERGE_VENUES
  )
    return [];
  try {
    const venues = z.array(merchant).max(100).parse(JSON.parse(process.env.HUGO_CONCIERGE_VENUES));
    if (new Set(venues.map((v) => v.id)).size === venues.length)
      return venues.filter((v) => !v.navigate || process.env.HUGO_WEB_AGENT === '1');
  } catch {
    /* Reject the entire configuration on an invalid entry. */
  }
  return [];
}

function driver() {
  return tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' });
}

export function practiceVenue(v: ConciergeVenue) {
  if (v.url === 'https://hugo-instagram.vercel.app/visit-lab/studio') return true;
  return (
    /^https:\/\/hugo-instagram\.vercel\.app\/guest\/(cedar|birch|fern)\/services$/.test(v.url) &&
    v.submitUrl === v.url.replace(/services$/, 'book')
  );
}

// Only a real public GET can be reused, once, for the initial quote. The
// reader is a per-turn closure. Neither it nor the HTML enters the draft.
type Reader = typeof documentHtml;
const firstReads = new WeakMap<Reader, { href: string; expires: number }>();
export function guestReader(href: string, read: Reader = documentHtml): Reader {
  let first: Promise<string> | undefined;
  const reader: Reader = (page, post, signal, limit) => {
    if (post || page.search || page.href !== href || limit) return read(page, post, signal, limit);
    if (!first) {
      first = read(new URL(href), undefined, signal);
      if (read === documentHtml) firstReads.set(reader, { href, expires: Date.now() + 5000 });
    }
    return first;
  };
  return reader;
}
function quoteReader(url: string, candidate?: Reader) {
  const current = candidate && firstReads.get(candidate);
  if (candidate && current?.href === url && firstReads.delete(candidate) && current.expires > Date.now())
    return candidate;
  return guestReader(url);
}

// Re-parse the declaration for each quote. Checkout always uses a fresh
// public GET for both rehearsal and the final check before submission.
async function verifyPublished(v: ConciergeVenue, read: Reader = documentHtml) {
  if (
    process.env.HUGO_WEB_AGENT !== '1' ||
    process.env.HUGO_CONCIERGE !== '1' ||
    process.env.HUGO_WEB_ENABLED !== '1' ||
    process.env.HUGO_LINK_CHECKOUT === '0' ||
    !v.id.startsWith('guest-')
  )
    return false;
  const { discoverGuest } = await import('./guest-discovery');
  const current = await discoverGuest(v.url, (page) => read(page, undefined, AbortSignal.timeout(5000)));
  return isDeepStrictEqual(current, v);
}

function approved(venue: ConciergeVenue) {
  return conciergeVenues().some((v) => isDeepStrictEqual(v, venue));
}
export function conciergeReady(venue?: ConciergeVenue) {
  return !!driver() && (venue ? approved(venue) : !!conciergeVenues().length);
}

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw Error('Unverified booking page');
}

const normalized = (s: string) =>
  s.normalize('NFKC').replaceAll('’', "'").replace(/\s+/g, ' ').trim().toLowerCase();
const canonical = (s: string) =>
  ' ' +
  normalized(s)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim() +
  ' ';
const has = (s: string, part: string) => canonical(s).includes(canonical(part));
const restaurant = (v: ConciergeVenue) => /^(?:restaurant|table|dining)$/i.test(v.service);
const dayOf = (v: ConciergeVenue, at: string) =>
  Temporal.Instant.from(at).toZonedDateTimeISO(localZone(v.timeZone, at)).toPlainDate().toString();
const calendarFormats = (['short', 'long'] as const).map(
  (month) => new Intl.DateTimeFormat('en-US', { month, year: 'numeric', day: 'numeric', timeZone: 'UTC' }),
);

// Both the offer and the receipt must identify the requested location,
// service, date, named staff member and number of guests unambiguously.
function identity(copy: string, v: ConciergeVenue, date: string, party?: number) {
  requireMatch(
    restaurant(v) ? !!party && Number.isInteger(party) && party > 0 && party <= 99 : party === undefined,
  );
  // A booking slot does not describe items, delivery instructions, seat
  // inventory or a payment. Matching a venue name cannot authorize those.
  requireMatch(
    !/\b(?:shopping cart|cart|basket|check[- ]?out|add to bag|order|buy|take[- ]?(?:out|away)|delivery|tickets?|seats?|purchase|upsell|add[- ]?on)\b/i.test(
      copy,
    ),
  );
  requireMatch(has(copy, v.name) && has(copy, v.area));
  requireMatch(has(copy, v.service) || (restaurant(v) && /\b(?:table|reservation|dining)\b/i.test(copy)));
  if (v.staff) requireMatch(has(copy, v.staff));
  const guests = [
    ...copy.matchAll(
      /\b(?:party(?: size)?(?: of)?|table for|guests|people)[: ]+(\d+)\b|\b(\d+) (?:guests?|people|persons?)\b/gi,
    ),
  ];
  requireMatch(!party || guests.length);
  requireMatch(guests.every((m) => Number(m[1] ?? m[2]) === (party ?? 1)));
  const stated = copy.match(
    /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:,? \d{4})?)\b/gi,
  );
  requireMatch(stated);
  for (const value of stated) {
    if (value === date) continue;
    const utc = new Date(date + 'T12:00Z');
    requireMatch(calendarFormats.some((fmt) => canonical(value) === canonical(fmt.format(utc))));
  }
  for (const m of copy.matchAll(/\b(\d+(?:\.\d+)?)\s*(mins?|minutes?|hrs?|hours?)\b/gi))
    requireMatch(Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1) === v.durationMinutes);
}

function policy(copy: string) {
  // Only supported pay-at-venue offers with explicit no-fee language.
  // Reject additional commitments, forms of payment and conditional terms.
  const terms = normalized(copy)
    .replace(
      /\bno (?:deposits?|prepayments?)(?: required)?(?:[,.]? (?:and |or )?)(?:no )?(?=(?:fees?|booking fees?)\b)/g,
      'no deposit. no ',
    )
    .replace(/\bno booking fees?, cancellation fees?,? (?:and|or) no[- ]show fees?\b/g, 'no fees')
    .replace(/\bno fees? (?:or|and) deposits?\b/g, 'no deposit. no fees');
  requireMatch(/\bno (?:deposits?|prepayments?)\b/.test(terms) && /\bno fees?\b/.test(terms));
  const rest = terms
    .replace(
      /\b(?:pay (?:in person|at (?:the )?(?:shop|venue|salon|studio|restaurant)|on arrival)|payment (?:in person|at (?:the )?venue|on arrival))\b/g,
      ' ',
    )
    .replace(/\bno (?:deposits?|prepayments?|fees?)\b/g, ' ');
  requireMatch(
    !/\b(?:fees?|deposit\w*|cards?|credit|debit|payment\w*|prepay\w*|pay|due now|costs?|charg\w*|penalt\w*|forfeit\w*|terms?|conditions?|agree\w*|consent|subscri\w*|offers?|membership|recurring|marketing|promot\w*|sms|texts?|gratuity|tax\w*|plus|minimum|upfront|starting|nonrefundable|refund\w*|cancel\w*|no[- ]show|waiver|if|unless|except|approx\w*|estimated)\b|%|[€£¥]/i.test(
      rest,
    ),
  );
}

// Dollars must be exact. Never convert a package estimate, a price range,
// an alternate currency or a per-person rate into a total.
function amount(copy: string, v: ConciergeVenue) {
  const money =
    /(?<![\p{L}\p{N}−-])(?:(CAD|USD)\s*)?\$\s*(\d{1,4})(?:\.(\d\d))?(?![\d.,]\d|\d)(?:\s*(CAD|USD)\b)?/giu;
  const matches = [...copy.matchAll(money)];
  const remaining = copy.replace(money, ' ');
  requireMatch(
    !/\p{Sc}|\b(?:usd|cad|eur|gbp|aud|nzd|jpy|cny|hkd|sgd|mxn|dollars?|cents?)\b/iu.test(remaining),
  );
  const free = /\b(?:free reservation|reservation free|free of charge|free admission|free class)\b/i.test(
    copy,
  );
  if (!matches.length) {
    if (free) return 0;
    return;
  }
  requireMatch(
    matches.length === copy.split('$').length - 1 &&
      !/\b(?:from|per|each|starting at|up to)\b|\/\s*(?:pp|person|guest)|\$\s*\d+(?:\.\d+)?\s*(?:CAD|USD)?\s*(?:[-–—+]|\bto\b)\s*\$?\d/i.test(
        copy,
      ),
  );
  const prices = matches.map((m) => {
    for (const currency of [m[1], m[4]]) if (currency) requireMatch(currency.toUpperCase() === v.currency);
    return Number(m[2]) * 100 + Number(m[3] ?? 0);
  });
  requireMatch(prices.every((n) => n === prices[0] && n <= 100000 && (!free || n === 0)));
  return prices[0];
}

function hour(copy: string) {
  requireMatch(!/\b(?:noon|midnight|utc|gmt|[pecm][ds]t)\b/i.test(copy));
  const times = [
    ...copy.matchAll(/\b(?:(\d{1,2})(?::([0-5]\d))?\s*([ap]m)\b|([01]\d|2[0-3]):([0-5]\d)\b)/gi),
  ];
  requireMatch(times.length === 1);
  const [, h, m, period, h24, m24] = times[0];
  if (period) requireMatch(+h > 0 && +h <= 12);
  const hr = period ? (+h % 12) + (period.toLowerCase() === 'pm' ? 12 : 0) : +h24;
  return String(hr).padStart(2, '0') + ':' + (m ?? m24 ?? '00');
}

type Control = { name: string; type: string; value: string };
type Choice = { value: string; label: string; datetime?: string; disabled?: boolean };
export type View = { summary: string; controls: Control[]; choices: Choice[]; cta: string };

// Inspect static, server-rendered pages in an isolated browser. Scripts,
// subresources, external POST overrides and competing actions are blocked.
async function inspectForm(page: Page, endpoint: string): Promise<View> {
  return page.evaluate(readBookingForm, endpoint);
}

// Serialized by Playwright. Keep all DOM logic self-contained here.
export function readBookingForm(endpoint: string): View {
  const form = document.forms[0];
  if (
    !form ||
    document.forms.length !== 1 ||
    form.action !== endpoint ||
    form.method !== 'post' ||
    form.enctype !== 'application/x-www-form-urlencoded' ||
    document.querySelector(
      'iframe,object,embed,base,meta[http-equiv],[form],[formaction],[formenctype],[formmethod],[formtarget],[target],[novalidate],[formnovalidate],textarea,[contenteditable],input[type="password"],input[type="checkbox"],input[type="image"],[readonly],style,[style],link[rel~="stylesheet"],template',
    )
  )
    throw Error();
  const controls: Control[] = [];
  const choices: Choice[] = [];
  let cta = '';
  const hidden = '[hidden],[inert],[aria-hidden=true]';
  // innerText alone omits collapsed terms and supplemental charges.
  for (const node of document.body.querySelectorAll(
    hidden + ',details:not([open]),dialog:not([open]),[popover]',
  )) {
    if (!(node instanceof HTMLOptionElement) && node.textContent?.trim()) throw Error();
  }
  // The summary excludes select controls. Never silently drop extra
  // conditions on an option group or a selected party-size label.
  if (form.querySelector('optgroup')) throw Error();
  const radioLabels = new Set<HTMLLabelElement>();
  const slotButtons: HTMLButtonElement[] = [];
  for (const el of form.elements) {
    if (el instanceof HTMLFieldSetElement) continue;
    if (!(
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLButtonElement
    ))
      throw Error();
    const visible = el.getClientRects().length && !el.closest(hidden);
    // A native slot grid uses the clicked button as both the submitter
    // and the time field. Accept one contiguous group with a single verb,
    // one field name and no alternative accessible labels or actions.
    if (el instanceof HTMLButtonElement && el.type === 'submit' && el.name) {
      const caption = /^(book|reserve|confirm)\s+(.+)$/i.exec(el.innerText.trim().replace(/\s+/g, ' '));
      if (
        !visible ||
        !caption ||
        !/^(?:appointment[_-]?)?(?:time|slot)(?:[_-]?id)?$/i.test(el.name) ||
        el.getAttribute('type')?.toLowerCase() !== 'submit' ||
        !el.value ||
        el.closest('label,[aria-disabled=true]') ||
        el.labels?.length ||
        el
          .getAttributeNames()
          .some((k) => !['id', 'class', 'type', 'name', 'value', 'disabled'].includes(k)) ||
        el.querySelectorAll('time').length > 1 ||
        (cta &&
          (cta !== caption[1] || slotButtons[0]?.name !== el.name || controls.at(-1)?.type !== 'submit'))
      )
        throw Error();
      for (const child of el.querySelectorAll('*')) {
        if (
          !child.matches('span,time,b,strong') ||
          child.getAttributeNames().some((k) => k !== 'class' && !(k === 'datetime' && child.matches('time')))
        )
          throw Error();
      }
      cta = caption[1];
      if (!slotButtons.length) controls.push({ name: el.name, type: 'submit', value: '' });
      slotButtons.push(el);
      choices.push({
        value: el.value,
        label: caption[2],
        datetime: el.querySelector('time')?.dateTime || undefined,
        disabled: el.matches(':disabled'),
      });
      continue;
    }
    if (el.type === 'submit') {
      if (cta || el.name || el.matches(':disabled') || !visible) throw Error();
      cta = el instanceof HTMLInputElement ? el.value : el.innerText.trim();
      if (!cta) throw Error();
      continue;
    }
    if (!el.name || (!visible && el.type !== 'hidden') || (el.type !== 'radio' && el.matches(':disabled')))
      throw Error();
    const field = { name: el.name, type: el.type, value: el.value };
    if (el instanceof HTMLInputElement && el.type === 'radio') {
      const label = el.labels?.[0];
      if (
        !label ||
        el.labels?.length !== 1 ||
        !label.getClientRects().length ||
        label.closest(hidden) ||
        !el.hasAttribute('value') ||
        radioLabels.has(label)
      )
        throw Error();
      radioLabels.add(label);
      if (!el.matches(':disabled'))
        choices.push({
          value: el.value,
          label: label.innerText.trim(),
          datetime: label.querySelector('time')?.dateTime || undefined,
        });
      if (!controls.some((f) => f.type === 'radio' && f.name === el.name)) controls.push(field);
    } else {
      if (
        el instanceof HTMLSelectElement &&
        /^(?:appointment[_-]?)?(?:time|slot)(?:[_-]?id)?$/i.test(el.name)
      ) {
        for (const opt of el.options) {
          if (opt.label.trim() !== opt.text.trim()) throw Error();
          if (opt.value && !opt.matches(':disabled') && !opt.hidden)
            choices.push({ value: opt.value, label: opt.text.trim() });
        }
      } else if (el instanceof HTMLSelectElement) {
        const selected = el.selectedOptions[0];
        if (
          !selected ||
          selected.hidden ||
          selected.matches(':disabled') ||
          !/^\d+(?: (?:guests?|people|persons?))?$/i.test(selected.label.trim()) ||
          selected.label.trim().split(' ')[0] !== selected.value
        )
          throw Error();
      }
      controls.push(field);
    }
  }
  // Read the visible page excluding the choices, which have their own
  // per-slot price. Never mistake the first option for a common price.
  const omitted = [...radioLabels, ...slotButtons, ...form.querySelectorAll('select')];
  for (const el of omitted) el.hidden = true;
  const summary = document.body.innerText;
  for (const el of omitted) el.hidden = false;
  return { summary: summary.replace(/[^\S\n]+/g, ' ').trim(), controls, choices, cta };
}

const key = (name: string) => name.toLowerCase().replace(/[_-]/g, '');
const aliases = {
  name: /^(?:full|customer|guest|client)?name$/,
  phone: /^(?:customer|guest|client)?(?:phone|mobile|tel)(?:number)?$/,
  slot: /^(?:appointment)?(?:time|slot)(?:id)?$/,
  party: /^(?:partysize|guests|people|persons|covers|guestcount)$/,
  date: /^(?:appointment|reservation)?(?:day|date)$/,
  service: /^service$/,
  staff: /^(?:staff|provider|stylist)$/,
};
type Field = keyof typeof aliases;
type Mapping = Partial<Record<Field, Control>>;
const placeholder = { name: 'Test Guest', phone: '+16045550100' };
function fields(view: View, v: ConciergeVenue, date: string, party?: number) {
  const result: Mapping = {};
  for (const c of view.controls) {
    requireMatch(/^[a-z][\w-]{0,47}$/i.test(c.name));
    const field = (Object.keys(aliases) as Field[]).find((f) => aliases[f].test(key(c.name)));
    requireMatch(field && !result[field]);
    switch (field) {
      case 'slot':
        requireMatch(c.type === 'radio' || c.type === 'select-one' || c.type === 'submit');
        break;
      case 'phone':
        requireMatch(!c.value && (c.type === 'tel' || c.type === 'text'));
        break;
      case 'name':
        requireMatch(!c.value && c.type === 'text');
        break;
      case 'staff':
      case 'service':
        requireMatch(c.type === 'hidden' && v[field] && normalized(c.value) === normalized(v[field]!));
        break;
      case 'date':
        requireMatch((c.type === 'hidden' || c.type === 'date') && c.value === date);
        break;
      case 'party':
        requireMatch(
          !!party && ['hidden', 'number', 'select-one'].includes(c.type) && c.value === String(party),
        );
        break;
    }
    result[field] = c;
  }
  requireMatch(result.slot && result.name && result.phone && (!party || result.party));
  requireMatch(
    /^(?:(?:book|reserve|confirm)(?: now| (?:a |my |your )?(?:booking|reservation|class|spot|appointment|table))?|complete booking)$/i.test(
      view.cta,
    ) ||
      ['book ' + v.service, 'reserve ' + v.service, 'confirm ' + v.service].some(
        (s) => normalized(view.cta) === normalized(s),
      ),
  );
  return { slot: result.slot, name: result.name, phone: result.phone };
}

export function listing(
  view: View,
  v: ConciergeVenue,
  date: string,
  party?: number,
  discovered?: string,
  action?: string,
) {
  if (v.navigate)
    requireMatch(
      discovered && validFormURL(discovered) && new URL(discovered).origin === new URL(v.url).origin,
    );
  if (v.discoverSubmit)
    requireMatch(v.navigate && !v.submitUrl && action && guestAction(action, new URL(v.url)) === action);
  identity(view.summary, v, date, party);
  requireMatch(!/\b(?:\d{1,2}:\d\d|\d{1,2}\s*[ap]m|noon|midnight)\b/i.test(view.summary));
  policy(view.summary);
  const common = amount(view.summary, v);
  const controls = fields(view, v, date, party);
  // A valid heading must not conceal a different location, service
  // or staff assignment alongside the available times.
  const bindAction = v.discoverSubmit || controls.slot.type === 'submit';
  if (bindAction) checkSummaryDetails(view.summary, v, null);
  const seen = new Set<string>();
  const starts = new Set<string>();
  requireMatch(view.choices.length <= 128);
  const slots = view.choices.flatMap((choice) => {
    requireMatch(choice.value.length <= 128 && /^[\w.:+-]+$/.test(choice.value) && !seen.has(choice.value));
    seen.add(choice.value);
    const text = normalized(choice.label);
    // Allow exactly one time, optional price, and separators. Hidden
    // conditions such as "3pm $25 + late charge" must never be dropped.
    const bare = text
      .replace(/(?:(?:cad|usd)\s*)?\$\s*\d{1,4}(?:\.\d\d)?(?:\s*(?:cad|usd))?/i, '')
      .replace(/\b(?:\d{1,2}(?::\d{2})?\s*[ap]m|\d{2}:\d{2})\b/i, '');
    requireMatch(text.length <= 100 && /^[\s·•,()|—–-]*(?:for)?[\s·•,()|—–-]*$/.test(bare));
    const at = hour(text);
    const start = appointmentInstant(date, at, v.timeZone);
    requireMatch(start && !starts.has(start));
    starts.add(start);
    if (/^\d{4}-\d\d-\d\dT/.test(choice.value))
      requireMatch(Temporal.Instant.compare(choice.value, start) === 0);
    if (choice.datetime) requireMatch(Temporal.Instant.compare(choice.datetime, start) === 0);
    if (/^\d\d:\d\d(?::\d\d)?$/.test(choice.value)) {
      requireMatch(
        !!view.controls.find((c) => aliases.date.test(key(c.name))) &&
          (choice.value === at || choice.value === at + ':00'),
      );
    } else if (/^\d{1,2}(?::\d\d)?[ap]m$/i.test(choice.value)) {
      requireMatch(!!view.controls.find((c) => aliases.date.test(key(c.name))) && hour(choice.value) === at);
    } else if (/^\d{1,2}:\d\d|^\d{4}-\d\d-\d\d$/i.test(choice.value)) {
      // Reject ambiguous clock-like identifiers, including offsets with no date.
      throw Error('Ambiguous slot value');
    }
    const amountHere = amount(text, v);
    const priceCents = amountHere ?? common;
    requireMatch(priceCents !== undefined && (common === undefined || priceCents === common));
    // Validate even disabled button labels so hiding the grid during
    // summary extraction cannot conceal fees or conflicting slot data.
    if (choice.disabled) return [];
    // Bind the exact user-visible terms and field mapping but not the
    // availability of unrelated times that can change between turns.
    const digest = createHash('sha256')
      .update(
        JSON.stringify([
          v.id,
          v.url,
          v.submitUrl,
          ...(v.navigate ? [discovered] : []),
          ...(v.discoverSubmit ? [v.name, v.area, action] : []),
          ...(bindAction ? [view.cta] : []),
          v.service,
          v.staff,
          v.timeZone,
          v.currency,
          v.durationMinutes,
          date,
          party ?? null,
          view.summary,
          view.controls.map((c) => [c.type, c.name]),
          choice,
        ]),
      )
      .digest('hex');
    return { slot: { id: digest, start, priceCents }, value: choice.value };
  });
  return { controls, slots };
}

// Both the live isolated browser and the offline checks must bind the
// freshly observed page to exactly the same offer and encoded fields.
export function rehearseBooking(view: View, offer: ReturnType<typeof listing>, request: SalonSlot) {
  const { controls, slots } = offer;
  const choice = slots.find(
    ({ slot }) =>
      slot.id === request.id && slot.start === request.start && slot.priceCents === request.priceCents,
  );
  if (!choice) return;
  const body = new URLSearchParams();
  for (const c of view.controls) {
    const value =
      c === controls.name
        ? placeholder.name
        : c === controls.phone
          ? placeholder.phone
          : c === controls.slot
            ? choice.value
            : c.value;
    body.append(c.name, value);
  }

  return { body, controls, value: choice.value, placeholder };
}

// A native booking form on a reviewed single-merchant origin may publish
// its own guest POST. Accept only canonical booking routes. Even a same-
// origin URL can't introduce an account, a record ID, a tenant or a query.
function guestAction(raw: string, page: URL) {
  const target = URL.parse(raw, page);
  requireMatch(target && target.origin === page.origin && validFormURL(target.href));
  requireMatch(raw === target.href || raw === target.pathname || raw === target.pathname.slice(1));
  requireMatch(
    /^\/(?:(?:en|en-ca|en-us)\/)?(?:(?:guest|online)\/)?(?:book|reserve|(?:bookings?|reservations?|appointments?)(?:\/(?:book|create|reserve|submit))?)\/?$/i.test(
      target.pathname,
    ),
  );
  return target.href;
}

// A matching POST URL alone could be a login or a newsletter form. Don't
// append a user's date or party size unless the page has one scheduling
// form and no competing action. The filtered form is checked again in Chromium.
function schedulingForm(html: string, url: URL, expected?: string) {
  requireMatch(Buffer.byteLength(html) <= 128 * 1024 && html.split('<', 3001).length <= 3000);
  let action: string | undefined;
  let schedule = false;
  function inspect(node: Tree.ChildNode, inside = false, depth = 0) {
    requireMatch(depth < 64);
    if (!('tagName' in node)) return;
    const attr = (name: string) => node.attrs.find((a) => !a.namespace && a.name === name)?.value;
    const tag = node.tagName;
    requireMatch(
      tag !== 'base' &&
        !node.attrs.some((a) =>
          ['form', 'formaction', 'formmethod', 'formenctype', 'formtarget'].includes(a.name),
        ),
    );
    if (!expected) {
      requireMatch(
        !node.attrs.some((a) => a.name.startsWith('on')) &&
          !['iframe', 'object', 'embed', 'template', 'script'].includes(tag) &&
          !(tag === 'meta' && attr('http-equiv') !== undefined),
      );
    }
    if (tag === 'form') {
      const raw = attr('action');
      requireMatch(!action && attr('method')?.toLowerCase() === 'post' && raw);
      if (expected) requireMatch(URL.parse(raw, url)?.href === expected);
      else
        requireMatch(
          !attr('target') &&
            (!attr('enctype') || attr('enctype')?.toLowerCase() === 'application/x-www-form-urlencoded'),
        );
      action = expected ?? guestAction(raw, url);
      inside = true;
    }
    if (attr('hidden') !== undefined || attr('inert') !== undefined || attr('aria-hidden') === 'true') return;
    if (inside && (tag === 'input' || tag === 'select' || tag === 'button')) {
      const field = key(attr('name') ?? ''),
        type = attr('type')?.toLowerCase();
      requireMatch(type !== 'password' && !/^(?:cc-|one-time-code)/i.test(attr('autocomplete') ?? ''));
      if (
        (aliases.slot.test(field) &&
          (tag === 'select' ||
            (tag === 'input' && type === 'radio') ||
            (tag === 'button' && type === 'submit' && attr('value')))) ||
        (tag === 'input' && aliases.date.test(field) && type === 'date')
      )
        schedule = true;
    }
    for (const child of node.childNodes) inspect(child, inside, depth + 1);
  }
  const page = parse(html, {
    onParseError(error) {
      if (!expected) requireMatch(error.code !== 'duplicate-attribute');
    },
  });
  for (const node of page.childNodes) inspect(node);
  requireMatch(action && schedule);
  return action;
}

// Re-discover on every quote and checkout. The terminal page is only
// evidence of where to look. Never use its unfiltered price or slots.
async function availability(v: ConciergeVenue, published: boolean, read: Reader) {
  const home = new URL(v.url);
  if (!v.navigate) return { url: home, endpoint: v.submitUrl ?? v.url };
  requireMatch(v.submitUrl || v.discoverSubmit);
  const { navigateBooking } = await import('./web-agent');
  const page = await navigateBooking(home, {
    goal: 'availability',
    target: v.submitUrl,
    service: v.service,
    read,
  });
  requireMatch(
    page &&
      (published || approved(v)) &&
      page.url.origin === new URL(v.url).origin &&
      validFormURL(page.url.href),
  );
  const endpoint = schedulingForm(page.html, page.url, v.submitUrl);
  return { url: new URL(page.url), endpoint };
}

async function inspect(
  v: ConciergeVenue,
  when: string,
  party?: number,
  request?: SalonSlot,
  published = false,
  firstRead?: Reader,
) {
  const engine = driver();
  const read = published && !request ? quoteReader(v.url, firstRead) : documentHtml;
  requireMatch(engine && (published ? await verifyPublished(v, read) : approved(v)));
  requireMatch(
    party === undefined
      ? !restaurant(v)
      : restaurant(v) && Number.isInteger(party) && party > 0 && party <= 99,
  );
  const date = dayOf(v, when);
  const { url, endpoint } = await availability(v, published, read);
  const discovered = v.navigate ? url.href : undefined;
  url.searchParams.set('date', date);
  if (party) url.searchParams.set('party_size', String(party));
  const [opened, html] = await Promise.allSettled([engine.open(url.hostname), documentHtml(url)]);
  if (opened.status !== 'fulfilled') {
    if (opened.reason instanceof BrowserCapacityError) throw opened.reason;
    throw Error('Booking browser unavailable');
  }
  const session = opened.value;
  try {
    requireMatch(html.status === 'fulfilled' && session.sessionId);
    if (v.discoverSubmit) requireMatch(schedulingForm(html.value, url) === endpoint);
    if (v.formTool) {
      // Do not carry toolautosubmit over to a manual-only date or tenant.
      const { discoverGuest } = await import('./guest-discovery');
      requireMatch(
        discovered === v.url && isDeepStrictEqual(await discoverGuest(v.url, async () => html.value), v),
      );
    }
    const page = await session.browser.newPage({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    page.setDefaultTimeout(2500);
    const headers = { 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'self'" };
    let loaded = false,
      blocked = false,
      clicked = false;
    let expected: string | undefined;
    await page.context().route('**/*', async (route) => {
      const req = route.request();
      if (!blocked && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        if (!loaded && req.method() === 'GET' && req.url() === url.href) {
          loaded = true;
          return route.fulfill({ contentType: 'text/html; charset=utf-8', headers, body: html.value });
        }
        if (
          expected &&
          !clicked &&
          req.method() === 'POST' &&
          req.url() === endpoint &&
          req.postData() === expected
        ) {
          clicked = true;
          return route.fulfill({ contentType: 'text/html', headers, body: '<body></body>' });
        }
      }
      blocked = true;
      await route.abort().catch(() => {});
    });
    await page.goto(url.href);
    const view = await inspectForm(page, endpoint);
    requireMatch(loaded && !blocked && page.url() === url.href);

    const offer = listing(view, v, date, party, discovered, endpoint);
    if (!request) return { slots: offer.slots.map((s) => s.slot) };
    const rehearsal = rehearseBooking(view, offer, request);
    if (!rehearsal) return { slots: [] };
    const { controls, body, value } = rehearsal;
    // Rehearse this exact booking offline with synthetic inputs. Only relay
    // the checked body after the durable claim. No client data in Browserbase.
    const form = page.locator('form');
    const input = (name: string) => form.locator('[name="' + name + '"]');
    if (controls.slot.type === 'radio')
      await input(controls.slot.name)
        .and(page.locator('input[value="' + value + '"]'))
        .check();
    else if (controls.slot.type === 'select-one') await input(controls.slot.name).selectOption({ value });
    await input(controls.name.name).fill(placeholder.name);
    await input(controls.phone.name).fill(placeholder.phone);
    const valid = await form.evaluate((el) => el instanceof HTMLFormElement && el.checkValidity());
    requireMatch(valid && !blocked && page.url() === url.href);
    expected = body.toString();
    const submit =
      controls.slot.type === 'submit'
        ? input(controls.slot.name).and(page.locator('button[value="' + value + '"]'))
        : form.getByRole('button', { name: view.cta, exact: true });
    await submit.click();
    requireMatch(clicked && !blocked && page.url() === endpoint);
    return { slots: [], verified: { body, name: controls.name.name, phone: controls.phone.name, endpoint } };
  } finally {
    await session.close().catch(() => {});
  }
}

export async function findConciergeSlots(
  v: ConciergeVenue,
  window: SalonWindow,
  party?: number,
  published = false,
  firstRead?: Reader,
): Promise<SalonSlot[]> {
  const from = Date.parse(window.from),
    until = Date.parse(window.until);
  if (!(from < until && until > Date.now())) return [];
  const { slots } = await inspect(v, window.from, party, undefined, published, firstRead);
  return slots
    .filter((s) => {
      const time = Date.parse(s.start);
      return time >= from && time < until && time > Date.now();
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}

// A venue heading can still be present when the actual booking summary
// assigns a different branch or provider. Check every explicit field, even
// when a matching value already appeared elsewhere on the page.
function checkSummaryDetails(rows: string, v: ConciergeVenue, guest?: SalonContact | null) {
  const copy = rows.split('\n').map(normalized).join('\n');
  const check = (labels: RegExp, expected?: string) => {
    for (const m of copy.matchAll(labels)) {
      requireMatch(expected);
      const value = copy.slice(m.index + m[0].length).trimStart();
      const target = normalized(expected);
      requireMatch(
        value.startsWith(target) &&
          /^(?:$| *[.,;·|\n!]| (?:at|on|for|with) | [\p{L} ]{1,24}:)/u.test(value.slice(target.length)),
      );
    }
  };
  check(/\b(?:location|branch|city|neighbou?rhood|area) *(?::|=| is |\n)/g, v.area);
  check(/\b(?:venue|merchant|business|shop)(?: name)? *(?::|=| is )/g, v.name);
  check(/\b(?:service|appointment type|class type) *(?::|=| is )/g, v.service);
  if (v.staff) {
    check(
      /\b(?:provider|barber|stylist|staff(?: member)?|instructor|therapist)(?: name)? *(?::|=| is |\n)/g,
      v.staff,
    );
    check(/\bwith +/g, v.staff);
  }
  // A quote contains unfilled contact labels. Only a receipt can identify
  // the guest, and any guest details shown there must match the submission.
  if (guest === null) return;
  check(
    /\b(?:(?:guest|customer|client|attendee|contact)(?: name)?|full name) *(?::|=| is |\n)|(?:^|[.;·|] *)name *(?::|=| is |\n)/gm,
    guest?.name,
  );
  check(
    /\b(?:booked|booking|reservation|appointment|confirmed) (?:under(?: the name(?: of)?)?[: ]+|for (?!\d|a table\b|party\b))/g,
    guest?.name,
  );
  for (const m of copy.matchAll(
    /\b(?:guest |customer |client )?(?:phone|mobile|tel)(?: number)? *(?::|=| is |\n)/g,
  )) {
    const number = /^(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?!\d)/.exec(
      copy.slice(m.index + m[0].length).trimStart(),
    );
    requireMatch(guest && number && '+1' + number[0].replace(/\D/g, '').slice(-10) === guest.phone);
  }
}

// Do not send a receipt containing a customer's data back to the browser
// or a model. Only a unique reference on an unambiguous confirmation counts.
export function confirmation(
  html: string,
  v: ConciergeVenue,
  slot: SalonSlot,
  party?: number,
  guest?: SalonContact,
) {
  let title = '';
  let practice = false;
  function read(node: Tree.ChildNode, depth: number): string {
    requireMatch(depth < 50);
    if ('value' in node) return node.value.replace(/\s+/g, ' ');
    if (!('tagName' in node)) return '';
    if (node.attrs.some((a) => a.name === 'data-hugo-practice')) {
      requireMatch(
        !practice &&
          node.tagName === 'main' &&
          node.attrs.some((a) => a.name === 'data-hugo-practice' && a.value === 'v1'),
      );
      practice = true;
    }
    if (node.tagName === 'head') {
      // A demo banner in the page title can invalidate the receipt. A
      // positive title can never substitute for proof in the body.
      title = node.childNodes
        .filter((child) => 'tagName' in child && child.tagName === 'title')
        .map((child) => read(child, depth + 1))
        .join(' ');
      return '';
    }
    requireMatch(
      ![
        'form',
        'input',
        'script',
        'style',
        'iframe',
        'template',
        'noscript',
        'button',
        'svg',
        'dialog',
        'details',
        'popover',
      ].includes(node.tagName),
    );
    requireMatch(
      !node.attrs.some((a) => ['hidden', 'inert', 'style', 'aria-hidden', 'popover'].includes(a.name)),
    );
    const copy = node.childNodes.map((child) => read(child, depth + 1)).join(' ');
    return /^(?:p|div|li|tr|td|th|dt|dd|br|h[1-6])$/.test(node.tagName) ? '\n' + copy + '\n' : copy;
  }
  requireMatch(html.split('<', 3001).length <= 3000);
  const rows = parse(html)
    .childNodes.map((n) => read(n, 0))
    .join(' ')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '');
  const text = rows.replace(/\s+/g, ' ').trim();
  requireMatch(
    /\b(?:booking|appointment|reservation|class|table) (?:is |has been )?confirmed\b|\bconfirmed (?:booking|appointment|reservation)\b/i.test(
      text,
    ),
  );
  requireMatch(
    !/\b(?:not|cannot|couldn.t|pending|declin\w*|cancel\w*|void\w*|fail\w*|expired|tentative|wait[- ]?list|unsuccessful|error|unavailable|deposit|fees?|require[sd]?|payment|unconfirmed|awaiting|approval|if|unless|when|once|subject to|provisional|on hold|reschedul\w*|moved to|rejected|refunded|revok\w*|revers\w*|unpaid|instead of|substitut\w*|changed to)\b|confirmed\s*\?/i.test(
      text,
    ),
  );
  requireMatch(
    !/\b(?:demo\w*|sandbox|simulat\w*|preview|mock|test(?:ing)?[- ](?:mode|only|booking|reservation|appointment)|sample (?:booking|reservation|receipt))\b/i.test(
      title + ' ' + text,
    ),
  );
  requireMatch(
    !/\b(?:verification|unverified|verify|to confirm|please confirm|confirm (?:your|by|via)|action needed|check your (?:e-?mail|inbox))\b/i.test(
      text,
    ),
  );
  const codes = [
    ...text.matchAll(
      /\b(?:confirmation(?: number| code| id)?|(?:booking )?reference)\s*(?:[:#]\s*)+([\w-]{1,64})(?=[.\s]|$)/gi,
    ),
  ];
  requireMatch(codes.length === 1 && bookingReference(codes[0][1]));
  requireMatch(practice === practiceVenue(v));
  if (practice) requireMatch(codes[0][1].startsWith('HX'));
  else requireMatch(!/\b(?:practice only|fictional business|zero real appointments)\b/i.test(text));
  checkSummaryDetails(rows, v, guest);
  const date = dayOf(v, slot.start);
  // Keep the end of a numeric reference separate from a following
  // "Guest name" label so it cannot be parsed as a party size.
  identity(rows.replace(/[^\S\n]+/g, ' '), v, date, party);
  requireMatch(
    appointmentInstant(date, hour(text), v.timeZone) === slot.start && amount(text, v) === slot.priceCents,
  );
  return codes[0][1];
}

export async function bookConciergeSlot(
  v: ConciergeVenue,
  slot: SalonSlot,
  contact: SalonContact,
  beforeSubmit: () => Promise<boolean>,
  party?: number,
  published = false,
): Promise<SalonReceipt> {
  const approval = { dispatched: false, expires: Math.min(Date.now() + 30000, Date.parse(slot.start)) };
  try {
    requireMatch(approval.expires > Date.now() && /^[a-f0-9]{64}$/.test(slot.id));
    requireMatch(validFormValue('name', contact.name) && /^\+1\d{10}$/.test(contact.phone));
    if (practiceVenue(v))
      requireMatch(published && contact.name === 'Hugo Tester' && contact.phone === '+12025550148');
    const { verified } = await inspect(v, slot.start, party, slot, published);
    if (!verified) return { status: 'unavailable' };
    verified.body.set(verified.name, contact.name);
    verified.body.set(verified.phone, contact.phone);
    const endpoint = new URL(verified.endpoint);
    const validEndpoint = () =>
      v.discoverSubmit
        ? guestAction(endpoint.href, new URL(v.url)) === endpoint.href
        : endpoint.href === (v.submitUrl ?? v.url);
    requireMatch(validEndpoint());
    requireMatch(published ? await verifyPublished(v) : approved(v));
    requireMatch(Date.now() < approval.expires && (await beforeSubmit()));
    requireMatch(Date.now() < approval.expires && (published || approved(v)) && validEndpoint());
    const html = await documentHtml(endpoint, { body: verified.body.toString(), id: randomUUID(), approval });
    requireMatch(approval.dispatched);
    return { status: 'confirmed', reference: confirmation(html, v, slot, party, contact) };
  } catch (error) {
    if (!approval.dispatched && error instanceof BrowserCapacityError) throw error;
    return { status: approval.dispatched ? 'uncertain' : 'failed' };
  }
}
