import type { Page } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../zone';
import type { AgentDecide, AgentRequest, AgentSelection } from './agent-types';
import type { ExploreBooking } from './agent-reason';
import { agentPage } from './agent-policy';
import { suspicious } from './hugo-safety';
import { menu } from './web-agent-browser-use';

type Control = {
  index: number;
  kind: 'click' | 'date' | 'option' | 'radio';
  group: string;
  section?: string;
  label: string;
  value: string;
  href?: string;
  when?: string;
  checked?: boolean;
  staff?: string;
};
type View = {
  url: string;
  copy: string;
  controls: Control[];
  final?: Record<string, string>;
};
type Action = { view: View; control: Control; date?: string };

// Serialized by Playwright. Re-read the active page before each action so reordering,
// replaced controls and late price changes cannot redirect an old click.
function interact(action: Action | null): View | 'changed' | 'acted' | null {
  // Read synchronous in-place transitions in the same browser round trip.
  for (let pass = 0; pass < 2; pass++) {
    const copy = document.body?.innerText.normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (
      !copy ||
      document.querySelector('[aria-busy=true],progress:not([value]),[role=progressbar]') ||
      /^(?:please wait|loading|checking availability)[. …]*$/i.test(copy)
    )
      return pass === 1 ? 'acted' : null;
    if (
      copy.length > 18000 ||
      document.querySelector(
        'iframe,object,embed,base,[contenteditable=true],input[type=password],[autocomplete^=cc-],[autocomplete=one-time-code],input[type=file],input[type=checkbox]:required',
      )
    )
      return null;
    const nodes = document.querySelectorAll<HTMLElement>(
      'a[href],button,select,input[type=date],input[type=radio],input[type=button],[role=button]',
    );
    if (nodes.length > 260) return null;
    const controls: Control[] = [];
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      if (node instanceof HTMLInputElement && !['button', 'radio', 'date'].includes(node.type)) continue;
      if (
        node.closest('[inert],[hidden],[aria-disabled=true],[aria-hidden=true]') ||
        node.matches(':disabled,[readonly],[formaction],[formtarget],[target],[download]') ||
        !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
        !node.getClientRects().length ||
        getComputedStyle(node).pointerEvents === 'none'
      )
        continue;
      if (node instanceof HTMLButtonElement && node.type !== 'button' && (node.form || node.type === 'reset'))
        continue;
      const group =
        (node.getAttribute('name') || '') +
        ' ' +
        (node.getAttribute('aria-label') || '') +
        ' ' +
        (node instanceof HTMLSelectElement
          ? (node.labels?.[0]?.childNodes[0]?.textContent?.slice(0, 64) ?? '')
          : '');
      if (node instanceof HTMLSelectElement) {
        if (node.multiple || node.options.length > 180) return null;
        const values = new Set<string>();
        for (const o of node.options) {
          if (!o.value) continue;
          if (values.has(o.value)) return null;
          values.add(o.value);
          if (o.matches(':disabled,[hidden]')) continue;
          controls.push({
            index,
            kind: 'option',
            group,
            label: o.label.trim(),
            value: o.value,
            checked: o.selected,
            when: o.dataset.start,
            staff: o.dataset.staff,
          });
        }
        continue;
      }
      const input = node instanceof HTMLInputElement;
      const kind =
        input && node.type === 'radio' ? 'radio' : input && node.type === 'date' ? 'date' : 'click';
      const label =
        (input ? (kind === 'click' ? node.value : node.labels?.[0]?.innerText) : node.innerText) ||
        node.getAttribute('aria-label') ||
        '';
      const times = node.querySelectorAll('time[datetime]');
      if (times.length > 1) continue;
      const when =
        node.dataset.start ??
        node.dataset.datetime ??
        node.dataset.date ??
        times[0]?.getAttribute('datetime') ??
        undefined;
      const value = input || node instanceof HTMLButtonElement ? node.value : '';
      const href = node instanceof HTMLAnchorElement ? node.href : undefined;
      controls.push({
        index,
        kind,
        group,
        section: node
          .closest('article,section,nav,main')
          ?.querySelector<HTMLElement>('h1,h2,h3')
          ?.innerText?.trim()
          .slice(0, 72),
        label: label.trim().replace(/\s+/g, ' '),
        value,
        when,
        href,
        checked: input ? node.checked : node.matches('[aria-pressed=true],[aria-selected=true]'),
        staff: node.dataset.staff,
      });
    }
    if (controls.length > 250) return null;
    const view: View = { url: location.href, copy, controls };
    const form = document.querySelector<HTMLFormElement>('form[method=post i]');
    if (form) {
      const fields = form.querySelectorAll<HTMLInputElement>('input[type=hidden]');
      view.final = {};
      for (const field of fields) {
        const key = field.name.toLowerCase().replace(/[_-]/g, '');
        if (!/^[a-z]{1,40}$/.test(key) || key in view.final || field.value.length > 160) return null;
        view.final[key] = field.value;
      }
    }
    if (!action || pass === 1) return view;
    if (JSON.stringify(view) !== JSON.stringify(action.view)) return 'changed';
    const { index, kind, value } = action.control;
    const element = nodes[index];
    if (
      (kind === 'option' && element instanceof HTMLSelectElement) ||
      (kind === 'date' && element instanceof HTMLInputElement)
    ) {
      const next = action.date ?? value;
      element.value = next;
      if (element.value !== next || !element.validity.valid) return null;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      if (element.isConnected) element.dispatchEvent(new Event('change', { bubbles: true }));
    } else element.click();
    if (action.control.href) return 'acted';
  }
  return null;
}

const norm = (text: string) => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
const day = /\b\d{4}-\d\d-\d\d\b/;
const dateTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?$/;
const clock = /\b(?:(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap]m)|([01]?\d|2[0-3]):([0-5]\d))\b/gi;
function local(at: string, r: AgentRequest) {
  return Temporal.Instant.from(at).toZonedDateTimeISO(localZone(r.timeZone, at));
}
const months = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?:,? (\d{4}))?\b/gi;
function dateLabel(label: string, year: number) {
  const days = [...label.matchAll(months)];
  if (days.length !== 1) return;
  const [, name, d, y] = days[0];
  const m = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(name.toLowerCase()) + 1;
  return Temporal.PlainDate.from(
    { year: y ? +y : year, month: m, day: +d },
    { overflow: 'reject' },
  ).toString();
}

function instant(c: Control, r: AgentRequest, chosenDay?: string) {
  const times = [...c.label.matchAll(clock)];
  if (times.length !== 1) return;
  const [, hour, minute, period, h24, m24] = times[0];
  const h = period ? (+hour % 12) + (period.toLowerCase() === 'pm' ? 12 : 0) : +h24;
  const m = +(minute ?? m24 ?? 0);
  const raw = c.when ?? c.value;
  const visible = c.label.match(day)?.[0] ?? dateLabel(c.label, local(r.window.from, r).year);
  const date = raw.match(/^\d{4}-\d\d-\d\d(?=T|$)/)?.[0] ?? visible ?? chosenDay;
  if (!date) return;
  if (
    /^\d\d:\d\d$/.test(c.value) &&
    c.value !== String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0')
  )
    return;
  const full = dateTime.test(raw);
  const source = full ? raw : date + 'T' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  const start = (
    full && /(Z|[+-]\d\d:\d\d)$/.test(raw)
      ? Temporal.Instant.from(source)
      : Temporal.PlainDateTime.from(source)
          .toZonedDateTime(localZone(r.timeZone, date + 'T12:00Z'), { disambiguation: 'reject' })
          .toInstant()
  ).toString({ smallestUnit: 'millisecond' });
  const zoned = local(start, r);
  const actual = zoned.toPlainDate().toString();
  if (
    zoned.hour !== h ||
    zoned.minute !== m ||
    zoned.second ||
    zoned.millisecond ||
    (visible && visible !== actual) ||
    (chosenDay && actual !== chosenDay)
  )
    return;
  const weekday = c.label.match(/\b(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b/i);
  if (weekday && weekday[1].toLowerCase() !== 'mon tue wed thu fri sat sun'.split(' ')[zoned.dayOfWeek - 1])
    return;
  const at = Date.parse(start);
  if (at > Date.now() && at >= Date.parse(r.window.from) && at < Date.parse(r.window.until)) return start;
}

function price(text: string, r: AgentRequest): number | undefined {
  const matches = [
    ...text.matchAll(
      /(?<![\d−-])(?:(CAD|USD)\s*)?\$\s*(\d{1,4})(?:\.(\d\d))?(?!\d|[.,]\d)(?:\s*(CAD|USD)\b)?/gi,
    ),
  ];
  if (
    /\b(?:per|each|from|starting|approximately)\b|[+%€£¥]|\$[\d., ]+(?:(?:USD|CAD)\s*)?(?:[-–—]|to)\s*\$?\d/i.test(
      text,
    ) &&
    matches.length
  )
    throw Error('Variable amount');
  if (matches.length !== text.split('$').length - 1) throw Error('Unclear amount');
  if (!matches.length) return /\bfree(?: reservation| appointment)?\b/i.test(text) ? 0 : undefined;
  let amount: number | undefined;
  for (const [, before, whole, decimal, after] of matches) {
    if ([before, after].some((code) => code && code.toUpperCase() !== r.currency))
      throw Error('Currency changed');
    amount = consistent(amount, +whole * 100 + Number(decimal ?? 0));
  }
  return amount;
}

type Progress = {
  service?: boolean;
  party?: number;
  date?: string;
  start?: string;
  staff?: string;
  priceCents?: number;
};
type Move = { control: Control; next: Progress; date?: string };
type Options = { signal?: AbortSignal; decide?: AgentDecide; explore?: ExploreBooking };
const navigation =
  /\b(?:book(?:ing)?s?|reserv(?:e|ations?)|schedul(?:e|ing)|appointments?|visits?|tables?|services?|slots?|openings|available|availability|times?|calendar|classes|sessions?)\b/i;
const forbidden =
  /\b(?:agree|accept|consent|cancel|checkout|confirm|complete|create|delete|deposit|enroll|finalize|finish|join|login|log in|modify|order|pay|payment|purchase|remove|reschedule|save|send|sign|submit|subscribe|terms|verify|waitlist)\b/i;
const busy =
  /\b(?:unavailable|sold out|closed|taken|booked|fully booked|no openings|not available|full|waitlist|disabled)\b/i;
const partyGroup = /\b(?:guests?|party(?: size)?|covers?|people|persons?)\b/i;
const serviceGroup = /\b(?:service|treatment|appointment type|activity)\b/i;
const category = (c: Control) => c.group.replace(/[_-]/g, ' ');
const numbered = /^(?:party of |table for )?(\d\d?)(?: people| guests?| persons?)?$/i;

function consistent<T>(before: T | undefined, after: T | undefined) {
  if (before !== undefined && after !== undefined && before !== after) throw Error('Offer changed');
  return before ?? after;
}

function checkPage(view: View, r: AgentRequest) {
  if (!agentPage(new URL(view.url), r)) return false;
  const copy = norm(view.copy);
  for (let i = 0; i < copy.length; i += 2600) if (suspicious(copy.slice(i, i + 2900))) return false;
  const terms = copy
    .replace(
      /\bno (?:deposits?|fees?|prepayments?|booking fees?)(?: required)?(?: (?:or|and) (?:deposits?|fees?))?\b/g,
      ' ',
    )
    .replace(
      /\b(?:pay|payment) (?:in person|at (?:the )?(?:shop|venue|salon|studio|restaurant)|on arrival)\b/g,
      ' ',
    );
  return !/\b(?:deposits?|fees?|prepayments?|payment required|pay now|buy now|credit card|non-?refundable|cancellation policy|no[- ]show|membership required|sign in to|log in to|login required|password|verification code|captcha|one[- ]time code|i agree)\b/.test(
    terms,
  );
}

function serviceOption(c: Control, r: AgentRequest) {
  const s = norm(c.label)
    .replace(/\s*(?:[·|–-]\s*)?(?:(?:cad|usd)\s*)?\$[\d.]+\s*(?:cad|usd)?$/, '')
    .replace(/^(?:choose|select|book|reserve) (?:an? )?/, '')
    .replace(/\s*(?:[·|–-]\s*)?\d+ min(?:utes?)?$/, '')
    .trim();
  return (
    s === norm(r.service) ||
    (r.service === 'haircut' && s === 'hair cut') ||
    (r.service === 'table' && /^(?:restaurant|dining|dinner|table reservation)$/.test(s))
  );
}
function field(c: Control) {
  return c.kind === 'option' || c.kind === 'radio';
}

function chooseDay(c: Control, wanted: string) {
  if (c.kind === 'date') return true;
  if (c.label.match(clock)) return false;
  return [c.when, c.value, c.label, dateLabel(c.label, Number(wanted.slice(0, 4)))].includes(wanted);
}
function safeControls(v: View, r: AgentRequest) {
  return v.controls.filter((c) => {
    if (
      c.label.length > 150 ||
      c.group.length > 140 ||
      c.value.length > 200 ||
      busy.test(c.label) ||
      forbidden.test(c.label)
    )
      return false;
    if (r.durationMinutes) {
      for (const m of c.label.matchAll(/\b(\d+(?:\.\d+)?)\s*(mins?|minutes?|hrs?|hours?)\b/gi))
        if (Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1) !== r.durationMinutes) return false;
    }
    if (c.href !== undefined) {
      const url = URL.parse(c.href);
      if (
        !url ||
        !agentPage(url, r) ||
        url.href === v.url ||
        forbidden.test(url.pathname.replace(/[_.-]/g, ' '))
      )
        return false;
    }
    return !c.staff || /^[\p{L}][\p{L} .’'-]{0,48}$/u.test(c.staff);
  });
}

// The decider can break a tie between vetted navigation labels. It cannot
// see customer or page data, invent links, choose prices or authorize writes.
async function chooseMove(v: View, r: AgentRequest, p: Progress, opts: Options): Promise<Move | undefined> {
  const controls = safeControls(v, r);
  const one = (c: Control, next: Progress, date?: string) => ({ control: c, next, date });
  const selected = { ...p };
  const service = controls.filter((c) => serviceOption(c, r));
  if (!p.service && service.length) {
    if (service.length !== 1) return;
    const c = service[0];
    selected.service = true;
    selected.priceCents = consistent(p.priceCents, price(c.label, r));
    if (!c.checked) return one(c, selected);
  } else if (
    controls.some((c) => field(c) && serviceGroup.test(category(c))) &&
    !service.some((c) => c.checked)
  )
    return;
  const party = controls.filter(
    (c) =>
      (field(c) && partyGroup.test(category(c))) ||
      /^(?:party of |table for )?\d\d? (?:guests?|people)$/i.test(c.label),
  );
  if (party.length && !selected.party) {
    const matches = party.filter((c) => Number(c.label.match(numbered)?.[1]) === r.party);
    if (matches.length !== 1) return;
    selected.party = r.party;
    if (!matches[0].checked) return one(matches[0], selected);
  }
  const from = local(r.window.from, r).toPlainDate().toString();
  const dates = controls.filter((c) => chooseDay(c, from));
  if (!selected.date && dates.length) {
    if (dates.length !== 1) return;
    const c = dates[0];
    selected.date = from;
    if (c.kind === 'date' && c.value !== from) return one(c, selected, from);
    if (c.kind !== 'date' && !c.checked) return one(c, selected);
  }
  if (!selected.start) {
    const pageDays = [...new Set(v.copy.match(/\b\d{4}-\d\d-\d\d\b/g))];
    const date =
      selected.date ?? (pageDays.length === 1 ? pageDays[0] : dateLabel(v.copy, Number(from.slice(0, 4))));
    const slots = controls
      .flatMap((c) => {
        const start = instant(c, r, date);
        return start ? [{ c, start }] : [];
      })
      .sort((a, b) => a.start.localeCompare(b.start));
    if (slots.length) {
      const { c, start } = slots[0];
      if (slots[1]?.start === start) return;
      selected.start = start;
      selected.priceCents = consistent(selected.priceCents, price(c.label, r));
      selected.staff =
        c.staff ?? c.label.match(/\bwith ([\p{L} .’'-]{1,48}?)(?=\s*(?:$|·|,|\||\$))/iu)?.[1]?.trim();
      if (!c.checked) return one(c, selected);
    } else if (controls.some((c) => dateTime.test(c.when ?? c.value) || !!c.label.match(clock))) return;
  }
  const forward = controls.filter(
    (c) =>
      c.kind === 'click' &&
      /^(?:next(?: step)?|continue|view openings|check availability|show times|guest details|continue to (?:guest )?details)$/i.test(
        c.label,
      ),
  );
  if (forward.length === 1) return one(forward[0], selected);
  if (selected.start) return;
  const links = controls.filter(
    (c) => c.kind === 'click' && navigation.test(c.label) && menu([c.label], 'booking'),
  );
  if (links.length === 1) return one(links[0], selected);
  if (!links.length && opts.explore && !v.final) {
    // The fallback cannot choose a service, submit, type, or choose dates.
    // Real hrefs stay inside the approved tenant and never reach the model.
    const choices = controls.filter(
      (c) =>
        c.kind === 'click' &&
        c.href &&
        c.label &&
        !c.when &&
        !c.staff &&
        !/[0-9$@]/.test(c.label) &&
        !/(?:help|about|privacy|pricing|polic|contact|support|directions|gift|newsletter|review|instagram|facebook|customer|account|remove|delete|follow|subscribe|join|register|order|consent)/i.test(
          c.label,
        ),
    );
    const index = await opts.explore(
      r.service,
      selected.service ? 'availability' : 'booking',
      choices.map((c) => ({ label: c.label, section: c.section ?? '' })),
    );
    if (index !== undefined && Number.isInteger(index) && choices[index])
      return one(choices[index], selected);
    return;
  }
  const labels = menu(
    links.map((c) => c.label),
    'booking',
  );
  if (!labels || !opts.decide) return;
  const index = await opts.decide(selected.service ? 'availability' : 'booking', labels);
  if (index !== undefined && Number.isInteger(index) && links[index]) return one(links[index], selected);
}

// The checkout verifier separately reconciles the entire final form,
// including hidden values and all guest fields. These checks also bind the
// offer displayed along the navigation path to the final booking step.
function ready(v: View, r: AgentRequest, p: Progress): AgentSelection | undefined {
  if (!v.final || !p.start || Date.parse(p.start) <= Date.now()) return;
  const amount = consistent(p.priceCents, price(v.copy, r));
  if (amount === undefined) return;
  const time = local(p.start, r);
  const clock = time.toPlainTime().toString({ smallestUnit: 'minute' });
  const date = time.toPlainDate().toString();
  let slot = false,
    day = false,
    party = false;
  let staff = p.staff;
  for (const [key, value] of Object.entries(v.final)) {
    if (/^(?:service|appointmenttype|servicename)$/.test(key) && norm(value) !== norm(r.service)) return;
    if (/^(?:price|total|amount)cents$/.test(key) && value !== String(amount)) return;
    if (key === 'currency' && value !== r.currency) return;
    if (/^(?:staff|provider|stylist|barber)$/.test(key)) staff = consistent(staff, value);
    if (/^(?:party|partysize|guests|guestcount|covers)$/.test(key)) {
      if (!r.party || value !== String(r.party)) return;
      party = true;
    }
    if (/^(?:date|day|appointmentdate|reservationdate)$/.test(key)) {
      if (value !== date) return;
      day = true;
    }
    if (
      /^(?:slot|slotid|start|time|appointmenttime|starttime|appointmentstart|datetime|startsat)$/.test(key)
    ) {
      if (value !== clock) {
        if (!dateTime.test(value) || Date.parse(value) !== Date.parse(p.start)) return;
        day = true;
      }
      slot = true;
    }
  }
  if (!slot || !day || party !== !!r.party) return;
  if (staff && (!/^[\p{L}][\p{L} .’'-]{0,48}$/u.test(staff) || !norm(v.copy).includes(norm(staff)))) return;
  return { start: p.start, priceCents: amount, ...(staff ? { staff } : {}) };
}

// The caller owns the isolated, GET-only browser and blocks new destinations
// at the network layer. A page selection is evidence for a quote only. The
// separate form verifier must re-check all terms before asking for approval.
export async function navigateBooking(
  page: Page,
  request: AgentRequest,
  options: Options = {},
): Promise<AgentSelection | undefined> {
  if (
    !agentPage(new URL(page.url()), request) ||
    !(Date.parse(request.window.until) > Math.max(Date.now(), Date.parse(request.window.from)))
  )
    return;
  const deadline = Date.now() + 15_000;
  const seen = new Set<string>();
  let progress: Progress = {};
  let retries = 0;
  let immediate: View | undefined;
  let following: string | undefined;
  let fieldPage: string | undefined;
  try {
    for (let steps = 0; steps < 18 && Date.now() < deadline && !options.signal?.aborted; steps++) {
      const view: ReturnType<typeof interact> =
        immediate ?? (await page.evaluate(interact, null).catch(() => null));
      immediate = undefined;
      // A navigation can already be in flight while the earlier document
      // is still visible. Wait for its replacement without repeating clicks.
      if (following && view && typeof view === 'object' && seen.has(JSON.stringify(view))) {
        const previous = following;
        following = undefined;
        await page
          .waitForURL((url) => url.href !== previous, {
            waitUntil: 'domcontentloaded',
            timeout: Math.max(1, Math.min(4200, deadline - Date.now())),
          })
          .catch(() => {});
        continue;
      }
      following = undefined;
      if (!view || typeof view === 'string' || seen.has(JSON.stringify(view))) {
        if (++retries > 4) return;
        await sleep(retries * (fieldPage ? 150 : 70), undefined, { signal: options.signal });
        continue;
      }
      if (!checkPage(view, request)) return;
      if (view.final && progress.start) return ready(view, request, progress);
      const move = await chooseMove(view, request, progress, options);
      // A native date/select value changes synchronously, while its change
      // handler may navigate or fetch inventory later. Don't type again or
      // ask a model to reinterpret that same intermediate state.
      if (!move && fieldPage === view.url && !view.final) {
        seen.add(JSON.stringify(view));
        continue;
      }
      if (!move || options.signal?.aborted || Date.now() >= deadline) return;
      const result = await page.evaluate(interact, { view, control: move.control, date: move.date });
      if (result === 'changed' && ++retries <= 4) continue;
      if (!result || result === 'changed') return;
      if (result !== 'acted') immediate = result;
      fieldPage = move.control.kind === 'click' ? undefined : view.url;
      if (move.control.href) following = view.url;
      progress = move.next;
      seen.add(JSON.stringify(view));
      retries = 0;
    }
  } catch {
    // A navigation or DOM that cannot be re-verified must end in handoff.
    return;
  }
}
