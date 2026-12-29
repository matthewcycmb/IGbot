import { conciergeReady, findConciergeSlots, bookConciergeSlot, practiceVenue } from './concierge-browser';
import { recordVerifiedBooking, type ReceiptRecorder } from './confirmation-image';
import {
  merchants,
  merchantTurn,
  dining,
  nonTableRequest,
  placeLink,
  type BrowserPlan,
} from './concierge-routing';
import { nearbyOpening, nearbyShops } from './local-haircut-flow';
import type { localAvailability } from './local-availability';
import { placesConfigured } from './concierge-places';
import {
  bookingTiers,
  checkoutOptions,
  isBrowserVenue as browserVenue,
  phoneForVenue,
} from './booking-dispatch';
import { offerPhoneInstead } from './concierge-phone';
import type { PhoneTools } from './concierge-jobs';
import { isDeepStrictEqual } from 'node:util';
import { localZone } from '../zone';
import type { Message } from '../planner';
import { areaReply, locationContext } from './bot-location';
import { enforcementActive } from './enforcement';
import { claimBooking } from './booking-claim';
import { bindWebBooking } from './web-agent-cancel';
import type { Thread } from './db';
import { reserveBrowserJobs } from './computer-use';
import { calendarCooldown, CalendarLimited, setmoreProvider } from './public-calendar-guard';
import { BrowserCapacityError } from './table-browser';
import { salonVenues } from './salon-venues';
import { parseSalonTurn } from './salon-language';
import { salonBrowserReady, findSalonSlots, bookSalonSlot } from './salon-browser';
import { squareSalonReady, findSquareSlots, bookSquareSlot } from './salon-square';
import { bookSetmoreGuest } from './setmore-guest';
import {
  guestShop,
  guestBookingEnabled,
  setmoreShop,
  setmoreSlotURL,
  publicHaircutSlots,
} from './salon-setmore';
import { salonBusy, addSalonEvent } from './salon-calendar';
import { bookingReference } from './salon-types';
import type { SalonContact, SalonSlot, SalonVenue, SalonWindow } from './salon-types';

export type SalonTools = {
  ready: (venue: SalonVenue) => boolean;
  find: typeof findSalonSlots;
  publicSlots?: typeof publicHaircutSlots;
  localSlots?: typeof localAvailability;
  book: typeof bookSalonSlot;
  busy: typeof salonBusy;
  add: typeof addSalonEvent;
};
const providers: SalonTools = {
  ready: (v) =>
    v.square
      ? process.env.HUGO_SALON_SQUARE_ENV === 'production' && squareSalonReady(v)
      : salonBrowserReady(v),
  publicSlots: publicHaircutSlots,
  find: (v, w) => (v.square ? findSquareSlots : findSalonSlots)(v, w),
  book: (v, s, c, before) => (v.square ? bookSquareSlot : bookSalonSlot)(v, s, c, before),
  busy: salonBusy,
  add: addSalonEvent,
};

function bookingTools(d: SalonDraft, injected?: SalonTools): SalonTools {
  return (
    injected ?? {
      ...providers,
      ready: (v) =>
        isGuestShop(v) ? guestBookingEnabled() : browserVenue(v) ? conciergeReady(v) : providers.ready(v),
      find: (v, w) =>
        browserVenue(v) ? findConciergeSlots(v, w, d.browserPlan?.party) : providers.find(v, w),
      book: (v, s, c, before) =>
        browserVenue(v)
          ? bookConciergeSlot(v, s, c, before, d.browserPlan?.party)
          : providers.book(v, s, c, before),
    }
  );
}
function serviceName(plan?: BrowserPlan) {
  if (!plan) return 'Haircut';
  if (dining(plan.service)) return plan.party ? 'Table for ' + plan.party : 'Table';
  return plan.service[0].toUpperCase() + plan.service.slice(1);
}

// Public availability never authorizes checkout. Only the separate exact
// guest venue is eligible to collect contact details and request approval.
const isGuestShop = (venue: SalonVenue) => venue.id === guestShop.id && isDeepStrictEqual(venue, guestShop);
const publicShop: SalonVenue = { ...setmoreShop, id: 'setmore-public', currency: 'CAD' };
type Offer = { venue: SalonVenue; slot: SalonSlot };
// Saved contact values stay in the private profile until the verified
// delivery step. A draft only knows which fields the user already supplied.
type Saved = { revision: string; name: boolean; phone: boolean };
export type SalonDraft = {
  kind: 'haircut';
  browserPlan?: BrowserPlan;
  phonePlan?: import('./concierge-phone').PhonePlan;
  timeZone: string;
  expect?: 'preference' | 'area' | 'contact' | 'confirm';
  window?: SalonWindow;
  previousWindow?: SalonWindow;
  area?: string;
  barber?: string;
  nearby?: boolean;
  onlineOnly?: boolean;
  checkCalendar?: boolean;
  skipCalendarPrompt?: boolean;
  addCalendar?: boolean;
  saved?: Saved;
  offer?: Offer;
  contact?: Partial<SalonContact>;
  question?: string;
  delivery?: { prompt: { id: string; text: string } };
};
export type SalonAnswer = { text: string; draft?: SalonDraft; browserPage?: string };
type Search = { search: () => Promise<SalonAnswer> };

function ask(d: SalonDraft, text: string, expect?: SalonDraft['expect']): SalonAnswer {
  return { text, draft: { ...d, expect, question: text } };
}
function matches(a: string, b: string) {
  const key = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll('’', "'").trim();
  return key(a) === key(b);
}
// merchantTurn strips the business name for date parsing. Don't let a
// dangling "at" turn "at North Cuts in Coquitlam" into a stylist named
// "in Coquitlam", or hide a real preference after the shop name.
function merchantRequest(body: string) {
  return body
    .replace(/\s+/g, ' ')
    .replace(/\b(at|with) , */gi, '$1 ')
    .replace(/, *(?=in |near |around |close to |with |by )/gi, ' ')
    .replace(/\b(?:at|with) (?=in |near |around |close to |with |by |for )/gi, '')
    .replace(/\b(?:by|with) (?:the )?(?:(?:barber|stylist) )?/gi, 'with ');
}
function slotLabel({ venue, slot }: Offer) {
  const date = new Date(slot.start);
  const timeZone = localZone(venue.timeZone, slot.start);
  const day = date.toLocaleDateString('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const at = date
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .replace(':00', '')
    .replace(/\s/g, '')
    .toLowerCase();
  const price = (slot.priceCents / 100).toFixed(2).replace(/\.00$/, '');
  return (
    venue.name +
    ' in ' +
    venue.area +
    ' on ' +
    day +
    ' at ' +
    at +
    (slot.priceCents ? ' for $' + price + ' ' + venue.currency : '') +
    (isGuestShop(venue) ? ' with Alex' : browserVenue(venue) && venue.staff ? ' with ' + venue.staff : '')
  );
}
function contactPrompt(d: SalonDraft) {
  const name = d.saved?.name && !d.contact?.name;
  const phone = d.saved?.phone && !d.contact?.phone;
  const needName = !name && !d.contact?.name;
  const needPhone = !phone && !d.contact?.phone;
  const need = needName && needPhone ? 'name and number' : needPhone ? 'phone number' : 'name';
  const saved = name && phone ? 'name and number' : name ? 'name' : phone ? 'number' : '';
  const guest = isGuestShop(d.offer!.venue);
  const profile = guest
    ? ' Cancel or reschedule up to 1 hour before. Setmore saves your details and may text or WhatsApp reminders.'
    : d.offer!.venue.square
      ? ' The shop needs a customer profile for the booking.'
      : '';
  const quote =
    (guest
      ? 'Found a haircut at '
      : d.browserPlan
        ? d.browserPlan.party
          ? 'Found a table for ' + d.browserPlan.party + ' at '
          : 'Found a spot for ' + d.browserPlan.service + ' at '
        : 'Found a spot at ') +
    slotLabel(d.offer!) +
    '.' +
    profile;
  const details = saved ? ' I’ll use your saved ' + saved + '.' : '';
  if (needName || needPhone)
    return ask(d, quote + details + ' What’s your ' + need + ' so I can book it?', 'contact');
  const calendar = d.addCalendar ? ' I’ll add it to your calendar too.' : '';
  return ask(d, quote + details + calendar + ' Works for u?', 'confirm');
}

function handoff(d: SalonDraft, venue?: SalonVenue): SalonAnswer {
  if (venue)
    return {
      ...(browserVenue(venue) && venue.discoverSubmit && { browserPage: venue.url }),
      text:
        'I couldn’t verify a slot at ' + venue.name + '. Nothing booked. You can check here.\n' + venue.url,
    };
  // Only use a known coarse place. Never interpolate untrusted contact text in a link.
  const area = d.area && areaReply(d.area);
  const link =
    area && !d.barber
      ? '\nhttps://www.google.com/maps/search/?api=1&query=' + encodeURIComponent('barbers in ' + area)
      : '';
  return {
    text: link
      ? 'I can’t book directly there yet. Here are nearby barbers you can check.' + link
      : 'I can’t book that shop directly yet. Send “book an appointment” with the link and I’ll check it.',
  };
}

// Guest checkout is a private pilot. Missing or malformed scope must
// preserve the public handoff even when the feature switch is on.
function guestChat(chat: string) {
  return (
    guestBookingEnabled() && /^meta:[\w-]{43}$/.test(chat) && process.env.HUGO_SETMORE_GUEST_CHAT === chat
  );
}

export function validSalon(d: SalonDraft, chat: string) {
  if (d.phonePlan) return process.env.HUGO_CONCIERGE === '1' && !d.offer;
  if (!d.offer) return !d.contact && !d.delivery;
  const { venue, slot } = d.offer;
  const at = Date.parse(slot.start);
  if (
    isGuestShop(venue) &&
    (!guestChat(chat) || !setmoreSlotURL(slot) || slot.priceCents !== 2500 || d.browserPlan)
  )
    return false;
  return (
    !!d.window &&
    d.timeZone === venue.timeZone &&
    at > Date.now() &&
    at >= Date.parse(d.window.from) &&
    at < Date.parse(d.window.until) &&
    (d.browserPlan
      ? merchants().some(
          (v) =>
            v.id === d.browserPlan!.venueId &&
            v.service === d.browserPlan!.service &&
            isDeepStrictEqual(v, venue),
        )
      : isGuestShop(venue) || salonVenues().some((v) => isDeepStrictEqual(v, venue)))
  );
}

export function salonStep(
  thread: Thread,
  source: Message,
  text: string,
  recent: Message[],
  actor: string,
  timeZone: string,
  previous?: SalonDraft,
  injected?: SalonTools,
  setup?: Saved & { area?: string; calendar?: boolean },
  plan?: BrowserPlan,
  phoneTools?: PhoneTools,
): SalonAnswer | Search {
  const d: SalonDraft = previous ?? { kind: 'haircut', timeZone };
  if (/https?:|\b(?:website|online|web|no calls?|don['’]?t call|do not call)\b/i.test(text))
    d.onlineOnly = true;
  if (plan) d.browserPlan = plan;
  const merchant = d.browserPlan
    ? merchants().find((v) => v.id === d.browserPlan!.venueId && v.service === d.browserPlan!.service)
    : undefined;
  if (d.browserPlan && !merchant)
    return { text: 'I can’t book that business directly right now. Nothing booked.' };
  if (merchant) {
    if (dining(merchant.service) && nonTableRequest(text))
      return { text: 'Got it, I stopped the table request. Nothing booked.' };
    d.timeZone = merchant.timeZone;
    d.barber = merchant.name;
    d.area = merchant.area;
  }
  const requested = merchant ? merchantTurn(text, merchant, d.browserPlan!, !!plan) : undefined;
  if (!previous && setup) {
    d.saved = { revision: setup.revision, name: setup.name, phone: setup.phone };
    d.addCalendar = (!merchant || /^haircut$/i.test(merchant.service)) && setup.calendar;
  }
  const body = plan && requested ? merchantRequest(requested.body) : (requested?.body ?? text);
  const turn = parseSalonTurn(body, source.at, d.timeZone, {
    expect: d.expect,
    window: d.window ?? d.previousWindow,
  });
  if (merchant) {
    if (plan) {
      // Never let a time clarification discard an unparsed place or staff
      // constraint and then resume with the configured defaults.
      if (turn.timeIssue && /\b(?:in|near|around|with|by|close to) \p{L}/iu.test(body))
        return { text: 'Can you resend the place, who you want, and the day and time together?' };
      const named = /\bwith /i.test(body);
      const area = turn.area ?? (!named && turn.barber && areaReply(turn.barber));
      if (area && !matches(area, merchant.area))
        return {
          text: 'I only have ' + merchant.name + ' in ' + merchant.area + '. Have a link for your location?',
        };
      if (
        turn.barber &&
        (named || (!matches(turn.barber, merchant.area) && !matches(turn.barber, merchant.name))) &&
        !(merchant.staff && matches(turn.barber, merchant.staff))
      )
        return {
          text: 'I can’t verify that person at ' + merchant.name + '. Do you have their booking link?',
        };
    }
    if (
      !plan &&
      (turn.nearby ||
        (turn.area && !matches(turn.area, merchant.area)) ||
        (turn.barber && !matches(turn.barber, merchant.name)))
    )
      return { text: 'I stopped the old request. What should I book and where?' };
    delete turn.nearby;
    delete turn.area;
    delete turn.barber;
  }
  if (turn.cancel)
    return {
      text: merchant
        ? 'Got it, I stopped the request. Nothing booked.'
        : 'Got it, I stopped the haircut request and cleared your details.',
    };
  if (/^wait[.! ]*$/i.test(text)) {
    delete d.contact;
    return ask(d, 'Okay, I’ll wait. Nothing booked. Say “go ahead” to review the details again.');
  }
  if (d.skipCalendarPrompt) {
    if (/^(?:yes|yep|yeah|ok|okay|sure|go ahead|without (?:it|my calendar))[.! ]*$/i.test(text))
      d.checkCalendar = false;
    else if (turn.checkCalendar !== false) return ask(d, 'Should I look without checking your calendar?');
    delete d.skipCalendarPrompt;
  }
  if (turn.addCalendar !== undefined) d.addCalendar = turn.addCalendar;
  else if (turn.checkCalendar === false) d.addCalendar = false;
  const changed =
    requested?.changed ||
    turn.timeIssue ||
    turn.window ||
    turn.barber ||
    turn.area ||
    turn.nearby ||
    (turn.checkCalendar !== undefined && turn.checkCalendar !== d.checkCalendar);
  if (turn.checkCalendar !== undefined) d.checkCalendar = turn.checkCalendar;
  if (changed) {
    delete d.offer;
    delete d.contact;
  }
  if (turn.nearby) {
    delete d.barber;
    d.nearby = true;
  }
  if (turn.area) d.area = turn.area;
  if (turn.barber) d.barber = turn.barber;
  if (!d.area && !d.barber && (d.nearby || setup?.area))
    d.area = locationContext([...recent, source], source.at)?.area ?? setup?.area;
  if (turn.timeIssue) {
    d.previousWindow = d.window;
    delete d.window;
  }
  if (turn.window) d.window = turn.window;
  if (merchant && dining(merchant.service) && !d.browserPlan?.party)
    return ask(d, d.window ? 'How many people?' : 'How many people, and what day and time?');
  if (!d.window)
    return ask(
      d,
      merchant
        ? 'What day and time works for ' + merchant.name + '?'
        : 'What day and time works for your haircut?',
    );
  if (!d.area && !d.barber)
    return d.nearby
      ? ask(d, 'What city or neighbourhood should I look in?', 'area')
      : ask(d, 'Gotcha, any specific barber or somewhere nearby?', 'preference');

  if (d.offer) {
    if (
      d.saved &&
      /\b(?:different|change|new|instead|don’t use|don't use)\b.*\b(?:number|phone|details|name)\b/i.test(
        text,
      )
    ) {
      d.saved.name = d.saved.phone = false;
      delete d.contact;
      return contactPrompt(d);
    }
    if (turn.name) (d.contact ??= {}).name = turn.name;
    if (turn.phone) {
      if (!/^\+1\d{10}$/.test(turn.phone)) {
        if (d.contact) delete d.contact.phone;
        return ask(
          d,
          'This shop needs a US or Canadian phone number. What number should I use for ' +
            slotLabel(d.offer) +
            '?',
          'contact',
        );
      }
      (d.contact ??= {}).phone = turn.phone;
    }
    // Every concierge quote and any use of saved details requires a
    // direct affirmative. Legacy salon guests can still confirm by
    // supplying the requested details in response to the quote.
    const needsYes =
      isGuestShop(d.offer.venue) || d.offer.venue.square || d.browserPlan || d.saved?.name || d.saved?.phone;
    if (needsYes ? !turn.confirm : !d.contact?.name || !d.contact.phone || (!turn.phone && !turn.name))
      return contactPrompt(d);
    const last = recent.at(-1);
    if (
      !last ||
      last.text !== d.question ||
      !last.privateForm ||
      d.expect !== (needsYes ? 'confirm' : 'contact')
    )
      return { text: 'I couldn’t verify the offer, so I didn’t book it.' };
    d.delivery = { prompt: { id: last.id, text: last.text } };
    delete d.question;
    return { draft: d, text: 'I couldn’t verify the booking. Check with the shop before trying again.' };
  }

  const tools = bookingTools(d, injected);
  const matchesArea: SalonVenue[] = merchant
    ? d.onlineOnly
      ? [merchant]
      : checkoutOptions(merchant)
    : [...salonVenues(), ...merchants().filter((v) => /^haircut$/i.test(v.service))].filter(
        (v) => (!d.area || matches(v.area, d.area)) && (!d.barber || matches(v.name, d.barber)),
      );
  if (!d.area && new Set(matchesArea.map((v) => v.area.toLowerCase())).size > 1)
    return ask(d, 'Which neighbourhood is that shop in?', 'area');
  if (
    !matchesArea.length &&
    process.env.HUGO_WEB_ENABLED === '1' &&
    process.env.HUGO_SALON_SETMORE === '1' &&
    (!d.area || matches(publicShop.area, d.area)) &&
    (!d.barber || matches(d.barber, '100 Stars')) &&
    tools.publicSlots
  ) {
    matchesArea.push(publicShop);
  }
  if (!matchesArea.length) {
    const local = nearbyShops(thread, d.barber, d.area);
    if (local.length) {
      if (d.barber && local.length > 1)
        return ask(d, 'Which location, ' + local.map((p) => p.area).join(' or ') + '?', 'area');
      if (d.timeZone !== 'America/Vancouver') {
        d.timeZone = 'America/Vancouver';
        delete d.window;
        return ask(d, 'What day and time works in ' + local[0].area + ' local time?');
      }
      // The directory doesn't establish appointment duration. Don't
      // silently ignore a request to check for calendar conflicts.
      if (d.checkCalendar)
        return ask(
          { ...d, skipCalendarPrompt: true },
          'I can’t verify how long this cut takes. Want me to look without checking your calendar?',
        );
      const window = d.window;
      return { search: () => nearbyOpening(thread, actor, local, window, tools.localSlots) };
    }
    const area = d.area && areaReply(d.area);
    if (
      process.env.HUGO_CONCIERGE === '1' &&
      process.env.HUGO_WEB_ENABLED === '1' &&
      !d.barber &&
      area &&
      placesConfigured()
    )
      return {
        search: async () => ({
          text: (await reserveBrowserJobs(thread, actor, 1))
            ? await placeLink('barber', area)
            : handoff(d).text,
        }),
      };
    return handoff(d);
  }
  const primary = merchant ?? matchesArea[0];
  const alternate = () => {
    // Only a uniquely named, reviewed business is eligible for a call.
    // Never convert a nearby search or a website-only request into a call.
    const phone =
      d.barber &&
      primary !== publicShop &&
      process.env.HUGO_CONCIERGE === '1' &&
      !d.onlineOnly &&
      phoneForVenue(primary, d.browserPlan?.party);
    return (phone && offerPhoneInstead(d, phone, source, phoneTools)) || handoff(d, primary);
  };
  const venues = matchesArea.filter((v) => v === publicShop || tools.ready(v));
  if (!venues.length) return alternate();
  if (!venues.every((v) => v.timeZone === venues[0].timeZone))
    return ask(d, 'Which shop should I check?', 'preference');
  if (d.timeZone !== venues[0].timeZone) {
    d.timeZone = venues[0].timeZone;
    delete d.window;
    return ask(d, 'What day and time works in ' + venues[0].area + ' local time?');
  }
  const window = d.window;
  return { search: () => findOffer(thread, actor, d, venues, window, tools, alternate) };
}

// The inbox lease covers read-only discovery. No thread lock, database client,
// contact details or previous browser session travel into the search.
const browserBusy =
  'My browser’s busy, so I couldn’t check that spot. Nothing booked. Try again in a minute.';
async function findOffer(
  thread: Thread,
  actor: string,
  d: SalonDraft,
  venues: SalonVenue[],
  window: SalonWindow,
  tools: SalonTools,
  alternate: () => SalonAnswer,
): Promise<SalonAnswer> {
  const offers: Offer[] = [];
  let checked = false;
  let busyBrowser = false;
  let busy: Awaited<ReturnType<SalonTools['busy']>>;
  for (const tier of bookingTiers(venues)) {
    // The dedicated public reader reserves once for concurrent identical searches.
    const shared = tier.length === 1 && tier[0] === publicShop && tools.publicSlots === publicHaircutSlots;
    const allowed = shared ? tier : tier.slice(0, await reserveBrowserJobs(thread, actor, tier.length));
    if (!allowed.length) {
      if (checked || busyBrowser) break;
      // Do not turn a spent search quota into an outbound call.
      return handoff(d, venues[0]);
    }
    const tail = Math.max(...venues.map((v) => v.durationMinutes)) * 60000;
    const [calendar, results] = await Promise.all([
      !busy && d.checkCalendar
        ? tools
            .busy(actor, {
              from: window.from,
              until: new Date(Date.parse(window.until) + tail).toISOString(),
            })
            .catch(() => undefined)
        : (busy ?? []),
      Promise.allSettled(
        allowed.map(async (venue) => ({
          venue,
          slots: shared
            ? await publicHaircutSlots(window, (count) => reserveBrowserJobs(thread, actor, count))
            : venue === publicShop
              ? await tools.publicSlots!(window)
              : await tools.find(venue, window),
        })),
      ),
    ]);
    if (!calendar)
      return ask(
        { ...d, skipCalendarPrompt: true },
        'I couldn’t check your calendar. Want me to look without it?',
        undefined,
      );
    busy = calendar;
    for (const result of results) {
      if (result.status !== 'fulfilled') {
        if (shared && result.reason instanceof CalendarLimited) return handoff(d, publicShop);
        if (result.reason instanceof BrowserCapacityError) busyBrowser = true;
        continue;
      }
      checked = true;
      const { venue, slots } = result.value;
      for (const slot of slots) {
        const start = Date.parse(slot.start);
        const end = start + venue.durationMinutes * 60000;
        if (
          !Number.isInteger(slot.priceCents) ||
          (slot.priceCents < 100 && !(browserVenue(venue) && slot.priceCents === 0)) ||
          slot.priceCents > 100000 ||
          !(start >= Date.parse(window.from) && start < Date.parse(window.until) && start > Date.now()) ||
          busy.some((b) => Date.parse(b.from) < end && Date.parse(b.until) > start)
        )
          continue;
        offers.push({ venue, slot });
      }
    }
    if (offers.length) break;
  }
  offers.sort(
    (a, b) => Date.parse(a.slot.start) - Date.parse(b.slot.start) || a.slot.priceCents - b.slot.priceCents,
  );
  if (!offers.length) {
    if (busyBrowser) return { text: browserBusy };
    if (!checked) return alternate();
    d.previousWindow = d.window;
    delete d.window;
    return ask(d, 'I couldn’t find an opening then. What other day or time works?');
  }
  if (offers[0].venue === publicShop) {
    const link = setmoreSlotURL(offers[0].slot);
    if (!link) return handoff(d, publicShop);
    if (guestChat(thread.id) && offers[0].slot.priceCents === 2500) {
      d.offer = { venue: guestShop, slot: offers[0].slot };
      return contactPrompt(d);
    }
    return {
      text:
        'I found a spot at ' +
        slotLabel(offers[0]) +
        ' with Alex. Finish booking here. Nothing’s reserved yet.\n' +
        link,
    };
  }
  d.offer = offers[0];
  const chosen = d.offer.venue;
  if (!browserVenue(chosen)) delete d.browserPlan;
  if (browserVenue(chosen) && !d.browserPlan) d.browserPlan = { venueId: chosen.id, service: chosen.service };
  return contactPrompt(d);
}

export async function finishSalonBooking(
  d: SalonDraft,
  id: string,
  actor: string,
  thread: Thread,
  stillCurrent: () => Promise<boolean>,
  injected?: SalonTools,
  recordReceipt?: ReceiptRecorder,
) {
  const tools = bookingTools(d, injected);
  const offer = d.offer;
  const stopped = 'I stopped before booking. Nothing was confirmed.';
  if (
    !offer ||
    !d.delivery ||
    !d.contact?.name ||
    !d.contact.phone ||
    !validSalon(d, thread.id) ||
    !tools.ready(offer.venue)
  )
    return stopped;
  const { venue, slot } = offer;
  const unknown = 'I couldn’t verify the booking. Check with ' + venue.name + ' before trying again.';
  let attempted = false;
  let authorized = false;
  let duplicate = false;
  let claimRequested = false;
  const current = async () =>
    validSalon(d, thread.id) && (await stillCurrent()) && !(await enforcementActive());
  const beforeSubmit = async () => {
    if (claimRequested || !validSalon(d, thread.id)) return false;
    claimRequested = true;
    if (d.checkCalendar) {
      const busy = await tools.busy(actor, {
        from: slot.start,
        until: new Date(Date.parse(slot.start) + venue.durationMinutes * 60000).toISOString(),
      });
      if (!busy || busy.length) return false;
    }
    if (!(await stillCurrent())) return false;
    attempted = await claimBooking(id, actor, thread.id, slot.start);
    duplicate = !attempted;
    authorized = attempted && (await current());
    return authorized;
  };
  try {
    const contact = { name: d.contact.name, phone: d.contact.phone };
    const guest = isGuestShop(venue);
    const receipt =
      guest && !injected
        ? await bookSetmoreGuest(slot, contact, beforeSubmit, current)
        : venue.square && !injected
          ? await bookSquareSlot(venue, slot, contact, beforeSubmit, current)
          : await tools.book(venue, slot, contact, beforeSubmit);
    if (duplicate || receipt.status === 'uncertain') return unknown;
    // Never invite a second checkout once the provider may have acted. A
    // denied approval or failed calendar check must not trigger a redirect.
    if (receipt.status !== 'confirmed') {
      if (attempted) return unknown;
      if (claimRequested || !(await current())) return stopped;
      if (receipt.status === 'unavailable')
        return 'That spot or price changed. Nothing booked. Send a new request or check here.\n' + venue.url;
      if (guest && calendarCooldown.paused(setmoreProvider))
        return 'I couldn’t recheck that time. Nothing booked. Check the calendar here.\n' + venue.url;
      return guest
        ? 'Setmore needs you to finish this one. Nothing booked.\n' + setmoreSlotURL(slot)
        : 'I stopped before booking. You can finish directly here.\n' + venue.url;
    }
    if (!authorized || !bookingReference(receipt.reference)) return unknown;
    if (browserVenue(venue))
      await bindWebBooking(id, actor, thread.id, venue, slot.start, receipt.reference).catch(() => {
        console.warn('Hugo could not link the verified booking to cancellation support.');
      });
    const calendar = d.addCalendar
      ? (await current().catch(() => false)) &&
        (await tools.add(actor, venue, slot, id, current).catch(() => false))
        ? ' Added to your calendar.'
        : ' I couldn’t verify the calendar entry.'
      : '';
    const service = browserVenue(venue) ? venue.service : 'haircut';
    const party = d.browserPlan?.party;
    const live = browserVenue(venue)
      ? !practiceVenue(venue)
      : !venue.square || process.env.HUGO_SALON_SQUARE_ENV === 'production';
    if (live && dining(service) === (party !== undefined))
      await recordVerifiedBooking(recordReceipt, venue, service, slot.start, party);
    return (
      'Booked! ' +
      serviceName(d.browserPlan) +
      ' at ' +
      slotLabel(offer) +
      '. Confirmation #' +
      receipt.reference +
      '.' +
      calendar
    );
  } catch (error) {
    if (!attempted && error instanceof BrowserCapacityError) return browserBusy;
    return attempted ? unknown : stopped;
  }
}
