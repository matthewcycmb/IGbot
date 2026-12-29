import { pickupQuote, preparePickup } from './hosted-pickup';
import { offerWaitlist } from './snappy-transfer';
import { paymentRequest, invitePayment, claimPayment } from './private-checkout';
import { pickupRequest, pickupIntake, validPickup, finishPickup, type PickupDraft } from './pickup-intake';
import {
  beginTestOrder,
  latestTestOrder,
  checkTestOrder,
  approveTestOrder,
  finishTestOrder,
  canTestOrder,
  allowedTestChat,
  type TestOrder,
} from './practice-order';
import { fillCart, locateItem, namedProduct, shareCart } from './merchant-cart';
import { productLink } from './storefront-checkout';
import {
  continueLinked,
  finishLinked,
  offerSavedDetails,
  previousLinkedAttempt,
  startLinked,
  linksEnabled,
  validLinked,
  type LinkedAnswer,
  type LinkedDraft,
} from './linked-checkout';
import { calLink } from './cal-link';
import { guestRequestURL } from './guest-discovery';
import { matchPublishedRequest } from './published-request';
import { tableIntake, validTableIntake, type TableIntake } from './table-intake';
import { serviceIntake, serviceLink, validServiceIntake, type ServiceIntake } from './service-intake';
import { guestReader } from './concierge-browser';
import { calendarProvider, setmoreProvider } from './public-calendar-guard';
import { bookingHelp, liveRequest } from './web-agent';
import { namedAgent } from './agent-policy';
import { bookingRoute } from './booking-dispatch';
import { claimBooking } from './booking-claim';
import {
  approveWebCancel,
  finishWebCancel,
  startWebCancel,
  validWebCancel,
  type WebCancelDraft,
} from './web-agent-cancel';
import { providerHandoff } from './provider-handoff';
import { mealMeSearch } from './mealme';
import { takeoutMenu } from './takeout-menu';
import { placeSearch, purchaseHandoff, reviewedAddress, type BrowserPlan } from './concierge-routing';
import { partnerRequest } from './concierge-partner';
import { travelRequest } from './concierge-travel';
import { scheduleChatReminder } from './chat-reminders';
import { bookingReminder, manageBooking } from './concierge-manage';
import { phoneFollowUp, phoneTurn, type PhonePlan } from './concierge-phone';
import { queueCall } from './concierge-jobs';
import { appointmentInstant, type Appointment } from './appointment-plan';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import type { RemoteMessage } from '../provider';
import type { Thread } from './db';
import type { BotReply } from './group-bot';
import {
  documentTransport,
  enabledBranch,
  joinRequest,
  waitlistBrowser,
  waitlistEngine,
  type FormTransport,
} from './waitlist';
import { acceptsBooking, cancelHaircut, haircutRequest, combinedCut, parseSalonTurn } from './salon-language';
import { serviceIntent, servicePrompt, isServicePrompt, supportedService } from './service-request';
import { readPreferences } from './personal-setup';
import { finishSalonBooking, salonStep, validSalon, type SalonDraft, type SalonAnswer } from './salon-flow';
import { pendingFor } from './reconcile';
import { isMetaChat, metaMode } from './meta-config';
import { takePreview } from './waitlist-preview';
import { chatVoice } from './chat-voice';
import { botHandle, directMessages, mac, open, scope, seal } from './config';
import { addressedText } from './bot-address';
import { privateDetails } from './action-intent';
import { multipleBookings, suspicious } from './hugo-safety';
import { recordVerifiedBooking, type ReceiptRecorder } from './confirmation-image';
import {
  bigWayBranches,
  branchURL,
  snappyPartyLimit,
  bigWayAnswer,
  isBigWay,
  isBranchQuestion,
  branchSelection,
} from './big-way';
import { actionInstruction } from './computer-request';
import { admitBrowser, browserLimitReply } from './computer-use';
import { bookingPageURL, inspectBookingPage } from './booking-page';
import {
  inspectForm,
  inspectPublishedForm,
  publishedEndpoint,
  submitForm,
  validFormURL,
  type FormSpec,
} from './request-form';
import {
  answerFields,
  wasMobileNotice,
  formSummary,
  partyCount,
  correction,
  correctionPrompt,
  formCheckIn,
  formPrompt,
  missingField,
  seedFields,
  validSlot,
  type FormDraft,
} from './form-fields';

const settings = z
  .array(
    z.strictObject({
      label: z
        .string()
        .min(2)
        .max(70)
        .regex(/^[\p{L}\d][\p{L}\p{M}\d &'’.-]+$/u),
      url: z.string().refine(validFormURL),
      button: z.enum(['Join waitlist', 'Sign up', 'Book appointment', 'Reserve']),
      savedDetailsFor: z.enum(['restaurant', 'fitness', 'personal-care']).optional(),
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
        })
        .default('America/Vancouver'),
    }),
  )
  .max(50);
function destinations(): FormDraft['spec'][] {
  if (process.env.HUGO_WEB_ENABLED !== '1' || !process.env.HUGO_REQUEST_FORMS) return [];
  try {
    return settings.parse(JSON.parse(process.env.HUGO_REQUEST_FORMS));
  } catch {
    return [];
  }
}

function canUsePublishedForm(t: Thread, url: string) {
  return (
    linksEnabled() &&
    process.env.HUGO_PUBLISHED_FORMS !== '0' &&
    process.env.HUGO_BROWSER_BOOKING !== '0' &&
    !t.is_group &&
    isMetaChat(t.id) &&
    !!t.meta_recipient &&
    metaMode() === 'active' &&
    bookingPageURL(url)?.href === url &&
    publishedEndpoint(url) &&
    !destinations().some((s) => s.url === url)
  );
}
const needsReview = (d: FormDraft) => !!d.saved || !!d.spec.published || !!d.snappy?.reviewPhone;

// Only compare a number the requester just supplied after the Snappy notice.
// Never substitute, retain or show the phone from the private booking profile.
async function differentMobile(c: PoolClient, t: Thread, actor: string, phone: string) {
  if (t.is_group || !isMetaChat(t.id) || !t.meta_recipient || metaMode() !== 'active') return false;
  const saved = (await readPreferences(c, actor))?.phone;
  const national = (number: string) => number.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return !!saved && national(saved) !== national(phone);
}

async function publishedDraft(
  t: Thread,
  url: URL,
  button: FormSpec['button'],
  read: ReturnType<typeof guestReader>,
  instruction: string,
  at: string,
  timeZone: string,
): Promise<FormDraft | undefined> {
  if (
    !canUsePublishedForm(t, url.href) ||
    suspicious(instruction) ||
    privateDetails(instruction) ||
    multipleBookings(instruction) ||
    serviceIntent(instruction)?.kind === 'sensitive'
  )
    return;
  const html = await read(url, undefined, AbortSignal.timeout(5000)).catch(() => undefined);
  if (!html) return;
  const form = await inspectPublishedForm(url.href, button, html);
  if (!form) return;
  const draft: FormDraft = {
    ...form,
    spec: { ...form.spec, timeZone: form.spec.publishedZone ?? timeZone },
    values: {},
  };
  if (matchPublishedRequest(draft, instruction, at)) return draft;
}

type Row = { id: string; payload: Buffer; sources: string[]; created_at: Date };
type Reply = Omit<BotReply, 'quoteId'>;
type LinkIntent = PickupDraft | LinkedDraft | TestOrder | TableIntake | ServiceIntake;
type Draft = FormDraft | SalonDraft | WebCancelDraft | LinkIntent;
const isLinked = (d: Draft): d is LinkIntent =>
  'kind' in d &&
  (d.kind === 'pickup' ||
    d.kind === 'linked' ||
    d.kind === 'test-order' ||
    d.kind === 'table-intake' ||
    d.kind === 'service-intake');
const isSalon = (d: Draft): d is SalonDraft => 'kind' in d && d.kind === 'haircut';
const isCancellation = (d: Draft): d is WebCancelDraft => 'kind' in d && d.kind === 'web-cancel';
export type FormSearch = {
  sources: string[];
  run: () => Promise<(c: PoolClient) => Promise<Reply | null>>;
};
const requester = (sender: string) => 'form:' + sender;
const binding = (t: Thread, id: string) => 'form:' + t.id + ':' + id;
const remove = (c: PoolClient, id: string) =>
  c.query("DELETE FROM bot_actions WHERE id=$1 AND state='draft' AND requester LIKE 'form:%'", [id]);
const lookup = async (c: PoolClient, t: Thread, sender: string) =>
  (
    await c.query<Row>(
      "SELECT id,payload,sources,created_at FROM bot_actions WHERE chat_id=$1 AND requester=$2 AND state='draft' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
      [t.id, requester(sender)],
    )
  ).rows[0];
const practiceAllowed = (url: string | undefined, t: Thread) =>
  (!url?.startsWith('https://hugo-instagram.vercel.app/guest/') &&
    !url?.startsWith('https://hugo-instagram.vercel.app/visit-lab/')) ||
  allowedTestChat(t.id);
const validIntent = (d: LinkIntent, t: Thread) => {
  if (d.kind === 'pickup') return linksEnabled() && validPickup(d);
  if (d.kind === 'test-order') return canTestOrder(t.id);
  if (d.kind === 'table-intake') return linksEnabled() && validTableIntake(d) && practiceAllowed(d.url, t);
  if (d.kind === 'service-intake') return linksEnabled() && validServiceIntake(d);
  return validLinked(d) && (d.target.kind !== 'guest' || practiceAllowed(d.target.venue.url, t));
};
const valid = (r: Row, t: Thread, d: Draft) =>
  +r.created_at >= +t.started_at &&
  Date.now() - +r.created_at < 600000 &&
  (isLinked(d)
    ? !t.is_group && isMetaChat(t.id) && !!t.meta_recipient && metaMode() === 'active' && validIntent(d, t)
    : isCancellation(d)
      ? validWebCancel(d, t)
      : isSalon(d)
        ? !t.is_group && isMetaChat(t.id) && validSalon(d, t.id)
        : d.snappy
          ? enabledBranch(d.spec.url)?.[1] === d.snappy.street && waitlistEngine() === d.snappy.engine
          : d.spec.published
            ? !d.saved && !d.spec.savedDetailsFor && canUsePublishedForm(t, d.spec.url)
            : destinations().some(
                (s) =>
                  s.label === d.spec.label &&
                  s.url === d.spec.url &&
                  s.button === d.spec.button &&
                  s.timeZone === d.spec.timeZone &&
                  s.savedDetailsFor === d.spec.savedDetailsFor &&
                  (!d.saved ||
                    (!t.is_group && isMetaChat(t.id) && !!t.meta_recipient && metaMode() === 'active')),
              ));
const needsPrivacy = (d: Pick<FormDraft, 'fields' | 'saved'>) =>
  !!d.saved || d.fields.some((f) => ['name', 'phone', 'email', 'service'].includes(f));
const cancel =
  /^\/?(?:cancel(?: (?:my |the )?(?:request|draft|booking|booking request|waitlist|appointment))?|stop|never ?mind|nvm|forget it|no(?:pe)?|nah|don['’]?t(?: send(?: it)?)?)[. !?]*$/i;
// A courtesy message can arrive in the same webhook batch as the last
// answer. It cannot authorize anything, change the request or cancel it.
const thanks = (text: string) =>
  /^(?:thanks?(?: you)?|thank you|ty|thx|tysm|thanks so much|🙏|👍)[.! ]*$/i.test(text.trim());
const safeReply = (text: string): Reply => ({ text, omitQuote: true });
const requestLink = {
  'Join waitlist': 'Can you send the waitlist link?',
  'Sign up': 'Can you send the signup link?',
  'Book appointment': 'Can you send the appointment link?',
  Reserve: 'Can you send the reservation link?',
};
const choosePlace = 'Which place is the waitlist for?';
const unsupported = 'I couldn’t verify that form. Finish on the site and keep your details there.';
const expired = 'I closed that request and cleared the details. Send the request again to start over.';
const profileChanged = 'Your setup changed, so I stopped before booking. Ask me again for a fresh spot.';

function intent(raw: string): FormSpec['button'] | undefined {
  const s = actionInstruction(raw.replace(/https?:\/\/\S+/gi, ' '))
    .trim()
    .replace(/^(?:hey |yo )?(?:(?:can|could|will|would) (?:you|u) )?(?:pls |please )?/i, '');
  if (
    !/^(?:join|put|add|get|sign|book|schedule|make|reserve|wait ?list|i (?:want to|wanna|need to)|help me)\b/i.test(
      s,
    ) ||
    /\b(?:do not|not|don['’]?t|cancel|never|already|remind|instead|either|or)\b/i.test(s)
  )
    return;
  if (/\b(?:wait[ -]?list|queue|line[ -]?up)\b/i.test(s) || (/^join\b/i.test(s) && /https:\/\//i.test(raw)))
    return 'Join waitlist';
  if (/\bsign (?:me |us )?up\b/i.test(s)) return 'Sign up';
  if (/\b(?:appointment|appt)\b/i.test(s)) return 'Book appointment';
  if (/\b(?:book|reserve|reservation)\b/i.test(s)) return 'Reserve';
}

// An invitation to a chat only enables listening. A specific request
// identifies the action and destination. A link, status check, condition
// or question about availability alone must never perform a write.
function wantsAction(raw: string) {
  const s = actionInstruction(raw.replace(/https?:\/\/\S+/gi, ' '))
    .trim()
    .replace(/^(?:hey |yo )?(?:(?:can|could|will|would) (?:you|u) )?(?:pls |please )?/i, '');
  return (
    /^(?:(?:i (?:want to|wanna|need to)|help me) )?(?:join|book|reserve|schedule|make (?:me |us )?(?:an? )?(?:appointment|reservation)|sign (?:me |us )?up|get (?:on|onto) (?:the )?(?:wait ?list|queue)|(?:put|add|get) (?:me|us) (?:on|onto|in|to|a))\b/i.test(
      s,
    ) &&
    !/\b(?:if|unless|maybe|might|would|should|check|show|look up|find|link|status|availability|available|how|whether|wait time|what|example|pretend|don't|don’t|not|never|cancel|hold off|instead|or|later|already|without|except)\b/i.test(
      s,
    )
  );
}

function matchName(text: string, label: string) {
  const clean = (v: string) =>
    ' ' +
    v
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' ';
  return clean(text).includes(clean(label));
}

// Only configured, fixed-service, ordinary booking forms may reuse contact
// details. Signups and forms with service, consent or email fields are excluded.
async function prepareContact(c: PoolClient, t: Thread, d: FormDraft, actor: string) {
  if (
    t.is_group ||
    !isMetaChat(t.id) ||
    !t.meta_recipient ||
    metaMode() !== 'active' ||
    !d.spec.savedDetailsFor ||
    !['Reserve', 'Book appointment'].includes(d.spec.button) ||
    !needsPrivacy(d) ||
    d.fields.some((f) => f === 'email' || f === 'service')
  )
    return;
  const profile = await readPreferences(c, actor);
  if (!profile) return;
  const name = !!profile.name && d.fields.includes('name');
  const phone = !!profile.phone && d.fields.includes('phone');
  if (!name && !phone) return;
  d.saved = { revision: profile.revision, name, phone };
  // The intake sees only fields still needed. The merchant schema will
  // independently check the full set immediately before the single POST.
  d.fields = d.fields.filter((f) => !(f === 'name' && name) && !(f === 'phone' && phone));
}

// Saved details and a new destination both require a review before submission.
async function store(
  c: PoolClient,
  t: Thread,
  m: Message,
  d: FormDraft,
  options: {
    previous?: Row;
    last?: Message;
    retry?: boolean;
    lead?: Message;
    prefix?: string;
    confirmed?: boolean;
  } = {},
): Promise<Reply> {
  const { previous, last, lead, retry, prefix } = options;
  const id = previous?.id ?? randomUUID();
  const sources = [...(previous?.sources ?? (lead ? [lead.id] : [])), m.id];
  const submit = !missingField(d) && (!needsReview(d) || !!options.confirmed);
  if (submit) {
    if (previous && (!last || !d.question || d.question !== last.text)) throw Error('Missing form question');
    d.delivery = last ? { prompt: { id: last.id, text: last.text } } : {};
    delete d.question;
  } else {
    d.question = chatVoice((prefix ?? '') + formPrompt(d, retry));
  }
  await c.query(
    `INSERT INTO bot_actions(id,chat_id,requester,sources,payload,state) VALUES($1,$2,$3,$4,$5,'draft')
    ON CONFLICT(id) DO UPDATE SET sources=excluded.sources,payload=excluded.payload,updated_at=now()`,
    [id, t.id, requester(m.senderId), sources, seal(binding(t, id), d)],
  );
  return {
    text: d.question ?? 'I couldn’t verify that submission.',
    form: { id, submit, sender: m.senderId, ...(submit && d.snappy && { snappy: true as const }) },
    omitQuote: true,
  };
}

// This runs before transcription, model context, link search and conversation
// history. Even a rejected answer stays inside the private intake boundary.
export async function formTurn(
  c: PoolClient,
  t: Thread,
  m: Message,
  raw: string,
  recent: Message[],
  actor: string,
  admit: () => Promise<boolean>,
  transport?: FormTransport,
  continuationOnly = false,
  timeZone = 'America/Vancouver',
): Promise<Reply | FormSearch | null | undefined> {
  if (
    scope() !== 'bot' ||
    !t.bot_approved ||
    !t.selected ||
    t.muted ||
    t.stopped ||
    m.senderId === 'owner' ||
    (!t.is_group && (!directMessages() || t.direct_peer !== m.senderId))
  )
    return;
  const row = await lookup(c, t, m.senderId);
  const text = raw.trim();
  const last = recent.at(-1);
  const age = Date.now() - Date.parse(m.at);
  async function saveCancellation(d: WebCancelDraft): Promise<Reply> {
    const id = row?.id ?? randomUUID();
    const submit = !!d.delivery;
    const values = [
      id,
      t.id,
      requester(m.senderId),
      [...(row?.sources ?? []), m.id],
      seal(binding(t, id), d),
    ];
    await c.query(
      `INSERT INTO bot_actions(id,chat_id,requester,sources,payload,state) VALUES($1,$2,$3,$4,$5,'draft')
       ON CONFLICT(id) DO UPDATE SET sources=excluded.sources,payload=excluded.payload,updated_at=now()`,
      values,
    );
    return {
      text: submit ? 'I couldn’t verify a cancellation.' : d.question,
      form: { id, submit, sender: m.senderId },
      omitQuote: true,
    };
  }
  async function persistLink(
    client: PoolClient,
    answer: LinkedAnswer | { text: string; draft?: LinkIntent; issue?: 'payment' },
    leadId?: string,
  ): Promise<Reply | null> {
    const current = await lookup(client, t, m.senderId);
    if (
      current?.id !== row?.id ||
      (row && (!current?.payload.equals(row.payload) || Date.now() - +row.created_at >= 600000))
    )
      return null;
    let d = answer.draft;
    if (d?.kind === 'linked' && !t.is_group && isMetaChat(t.id) && !d.delivery) {
      const previous = await previousLinkedAttempt(client, d, actor);
      if (previous) {
        if (!previous.draft) {
          if (row) await remove(client, row.id);
          return safeReply(previous.text);
        }
        d = previous.draft;
        answer = previous;
      }
      if (d.profileRevision || d.expect === 'details') {
        const profile = await readPreferences(client, actor);
        if (d.profileRevision && d.profileRevision !== profile?.revision) {
          if (row) await remove(client, row.id);
          return safeReply(profileChanged);
        }
        const reviewed = offerSavedDetails(d, profile);
        if (reviewed?.draft) {
          d = reviewed.draft;
          answer = reviewed;
        }
      }
    }
    if (!d) {
      if (row) await remove(client, row.id);
      return { ...safeReply(answer.text), ...('issue' in answer && answer.issue && { issue: answer.issue }) };
    }
    if (!validIntent(d, t)) {
      if (row) await remove(client, row.id);
      return safeReply(expired);
    }
    const id = row?.id ?? randomUUID();
    const submit = !!d.delivery;
    if (!submit) d.question = chatVoice(answer.text);
    const sources = [...(row?.sources ?? (leadId ? [leadId] : [])), m.id];
    await client.query(
      `INSERT INTO bot_actions(id,chat_id,requester,sources,payload,state) VALUES($1,$2,$3,$4,$5,'draft')
      ON CONFLICT(id) DO UPDATE SET sources=excluded.sources,payload=excluded.payload,updated_at=now()`,
      [id, t.id, requester(m.senderId), sources, seal(binding(t, id), d)],
    );
    const ready =
      (d.kind === 'linked' && d.expect === 'confirm') || (d.kind === 'pickup' && d.step === 'approve');
    const approvalTurns = submit || ready ? sources.length : undefined;
    return {
      text: d.question ?? answer.text,
      form: { id, submit, sender: m.senderId, ...(approvalTurns && { approvalTurns }) },
      omitQuote: true,
    };
  }
  async function pickup(previous?: PickupDraft): Promise<FormSearch> {
    const profile = previous?.step === 'approve' ? undefined : await readPreferences(c, actor);
    const contact = { name: profile?.name, phone: profile?.phone };
    return {
      sources: row?.sources ?? [],
      run: async () => {
        const answer = await pickupIntake(text, actor, contact, previous);
        if (answer?.draft?.delivery && last && previous?.question === last.text) {
          answer.draft.delivery = { approval: m.id, prompt: { id: last.id, text: last.text } };
        }
        return async (client) => {
          if (profile && (await readPreferences(client, actor))?.revision !== profile.revision) {
            if (row) await remove(client, row.id);
            return safeReply(profileChanged);
          }
          return persistLink(client, answer ?? { text: 'Stopped. Nothing ordered.' });
        };
      },
    };
  }
  const haircut = async (
    d?: SalonDraft,
    phone?: PhonePlan,
    plan?: BrowserPlan,
  ): Promise<Reply | FormSearch | null> => {
    const preferences = await readPreferences(c, actor);
    if (d && d.saved?.revision !== preferences?.revision) {
      if (row) await remove(c, row.id);
      return safeReply(profileChanged);
    }
    const setup = preferences && {
      revision: preferences.revision,
      area: preferences.area,
      calendar: preferences.calendar,
      name: !!preferences.name,
      phone: !!preferences.phone,
    };
    const call = d?.phonePlan ?? phone;
    const step = call
      ? phoneTurn(
          call,
          text,
          m,
          recent,
          d ?? {
            kind: 'haircut',
            timeZone: 'America/Vancouver',
            saved: setup && { revision: setup.revision, name: setup.name, phone: false },
          },
          transport?.concierge,
        )
      : salonStep(
          t,
          m,
          text,
          recent,
          actor,
          timeZone,
          d,
          transport?.salon,
          setup,
          plan,
          transport?.concierge,
        );
    const persist = async (client: PoolClient, answer: SalonAnswer): Promise<Reply> => {
      if (!answer.draft) {
        if (row) await remove(client, row.id);
        return {
          ...safeReply(answer.text),
          ...(answer.browserPage && !t.is_group && { browserPage: answer.browserPage }),
        };
      }
      const id = row?.id ?? randomUUID();
      const submit = !!answer.draft.delivery;
      if (!submit) answer.draft.question = chatVoice(answer.text);
      await client.query(
        `INSERT INTO bot_actions(id,chat_id,requester,sources,payload,state) VALUES($1,$2,$3,$4,$5,'draft')
        ON CONFLICT(id) DO UPDATE SET sources=excluded.sources,payload=excluded.payload,updated_at=now()`,
        [
          id,
          t.id,
          requester(m.senderId),
          [...(row?.sources ?? []), m.id],
          seal(binding(t, id), answer.draft),
        ],
      );
      return {
        text: answer.draft.question ?? answer.text,
        form: { id, submit, sender: m.senderId },
        omitQuote: true,
      };
    };
    if (!('search' in step)) return persist(c, step);
    return {
      sources: row?.sources ?? [],
      run: async () => {
        const answer = await step
          .search()
          .catch(() => ({ text: 'I couldn’t check openings just now. Nothing booked.' }));
        return async (client) => {
          // The read ran outside the transaction. Never revive an expired or
          // replaced draft even if the worker retained its original lease.
          const current = await lookup(client, t, m.senderId);
          if (
            current?.id !== row?.id ||
            (row && (!current?.payload.equals(row.payload) || Date.now() - +row.created_at >= 600000))
          )
            return null;
          if (setup && (await readPreferences(client, actor))?.revision !== setup.revision) {
            if (current) await remove(client, current.id);
            return safeReply(profileChanged);
          }
          return persist(client, answer);
        };
      },
    };
  };
  const fresh = age >= -5000 && age < 300000 && !recent.some((x) => x.at > m.at);
  if (row) {
    const close = async (message: string) => {
      await remove(c, row.id);
      return fresh ? safeReply(message) : null;
    };
    const cancelled = cancel.test(text);
    let d: Draft;
    try {
      d = open<Draft>(binding(t, row.id), row.payload);
    } catch (error) {
      // Even a damaged draft must be removable without using the request budget.
      if (!cancelled) throw error;
      return close('I closed the draft and cleared your details. Check with the venue about any booking.');
    }
    if (isCancellation(d)) {
      if (d.delivery) return close('Check with the venue before retrying. I can’t verify that cancellation.');
      if (
        !fresh ||
        !valid(row, t, d) ||
        row.sources.length !== 1 ||
        row.sources[0] !== d.request.id ||
        !approveWebCancel(d, t, m, text, recent)
      )
        return close('I didn’t send a cancellation. Ask again if you want to cancel.');
      return saveCancellation(d);
    }
    // Closing a draft cannot undo a provider write. After a worker interruption
    // the delivery may have reached the venue even if no receipt came back.
    if (d.delivery && (cancelled || cancelHaircut(text))) {
      const unsent = await c.query(
        "SELECT 1 FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND status='pending' AND attempted_at IS NULL",
        [t.id, row.sources.at(-1)],
      );
      return close(
        unsent.rowCount
          ? 'Got it, I cancelled the draft before sending it.'
          : 'I closed the request here. I can’t verify whether it went through. Check with the venue.',
      );
    }
    if (cancelled) return close('Got it, I cancelled the draft and cleared its details.');
    if (isLinked(d) && cancelHaircut(text)) return close('Got it, I stopped the request. Nothing booked.');
    if (isSalon(d) && d.phonePlan && cancelHaircut(text))
      return close('Got it, I stopped the request. No call made.');
    if (isSalon(d) && d.browserPlan && cancelHaircut(text))
      return close('Got it, I stopped the request. Nothing booked.');
    if (isSalon(d) && cancelHaircut(text))
      return close('Got it, I stopped the haircut request and cleared your details.');
    if (!fresh || !(await admit())) return null;
    if (!valid(row, t, d) || row.sources.length >= 14) return close(expired);
    if (d.delivery && thanks(m.text)) return null;
    if (d.delivery) return close('I stopped this request. Check with the site before trying again.');
    if (isSalon(d) || isLinked(d)) {
      if (!d.question || m.voiceKey) return close(expired);
      if (
        !last?.privateForm ||
        last.senderId !== 'owner' ||
        last.replyTo !== row.sources.at(-1) ||
        last.text !== d.question ||
        (m.replyTo && m.replyTo !== last.id)
      ) {
        const pending = await c.query(
          "SELECT 1 FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND status IN ('pending','sending')",
          [t.id, row.sources.at(-1)],
        );
        if (pending.rowCount) return null;
        return close(expired);
      }
      if (isLinked(d)) {
        if (d.kind === 'table-intake' || d.kind === 'service-intake') {
          const answer =
            d.kind === 'service-intake' ? serviceLink(text, d) : tableIntake(text, m.at, timeZone, d);
          if (!answer) return close('I stopped that request. Nothing booked.');
          const { instruction, url } = answer;
          if (!practiceAllowed(url ?? ('draft' in answer ? answer.draft?.url : undefined), t))
            return close('That’s a private practice site. Send the business’s public booking link instead.');
          if (!instruction || !url) return persistLink(c, answer);
          if (calendarProvider(url) === setmoreProvider) return close(answer.text);
          const requestedAt = d.kind === 'service-intake' ? d.requestedAt : m.at;
          return {
            sources: row.sources,
            run: async () => {
              if (!calLink(url) && !(await admitBrowser(t, actor))) {
                const text = await browserLimitReply(t, actor);
                return (client) => persistLink(client, { text: text + ' Nothing booked.' });
              }
              const read = guestReader(url, documentTransport(transport));
              const result = await startLinked(instruction, requestedAt, timeZone, read, transport?.linked);
              if (!result && !calLink(url)) {
                const next = await publishedDraft(
                  t,
                  new URL(url),
                  d.kind === 'table-intake' ? 'Reserve' : 'Book appointment',
                  read,
                  instruction,
                  requestedAt,
                  timeZone,
                );
                if (next)
                  return async (client) => {
                    const current = await lookup(client, t, m.senderId);
                    if (
                      current?.id !== row.id ||
                      !current.payload.equals(row.payload) ||
                      !valid(current, t, d)
                    )
                      return null;
                    return store(client, t, m, next, { previous: row });
                  };
              }
              if (!result && d.kind === 'service-intake' && !calLink(url)) {
                // An unrecognized page can still offer a read-only handoff.
                // Reuse the public read and retire this intake before replying.
                const help = await bookingHelp(new URL(url), { read, service: d.service, goal: 'booking' });
                return async (client) => (await persistLink(client, help)) && help;
              }
              return (client) => persistLink(client, result ?? { text: answer.text });
            },
          };
        }
        if (d.kind === 'pickup') return pickup(d);
        if (d.kind === 'test-order') return persistLink(c, approveTestOrder(d, text, m.id, last));
        const answer = continueLinked(d, text, m.at, m.id, last, transport?.linked);
        if (!('search' in answer)) return persistLink(c, answer);
        return {
          sources: row.sources,
          run: async () => {
            const updated =
              d.target.kind === 'guest' && !(await admitBrowser(t, actor))
                ? { text: (await browserLimitReply(t, actor)) + ' Nothing booked.' }
                : await answer.search();
            return (client) => persistLink(client, updated);
          },
        };
      }
      return haircut(d);
    }
    const field = missingField(d);
    if ((!field && !needsReview(d)) || !d.question || (t.is_group && needsPrivacy(d))) return close(expired);
    if (d.saved) {
      if (cancelHaircut(text)) return close('Got it, nothing booked.');
      if ((await readPreferences(c, actor))?.revision !== d.saved.revision) return close(profileChanged);
      if (
        /\b(?:different|change|new|instead|don['’]t use)\b.*\b(?:number|phone|details|name)\b/i.test(text)
      ) {
        return close('I stopped this request. Update your saved details in setup and ask again.');
      }
    }
    const checkIn = !m.voiceKey && ((!text && !!m.text.trim()) || formCheckIn(text));
    // Never use an old review or an answer belonging to a different member.
    const prompt = t.is_group && m.replyTo ? recent.find((h) => h.id === m.replyTo) : last;
    if (!prompt || prompt.senderId !== 'owner' || prompt.replyTo !== row.sources.at(-1)) {
      if (t.is_group) return null;
      // A failed question or an intervening reminder can leave a valid
      // private draft with no matching prompt. Never take this message as
      // an answer. Ask again only when the previous send has settled.
      const pending = await c.query(
        "SELECT 1 FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND status IN ('pending','sending')",
        [t.id, row.sources.at(-1)],
      );
      if (pending.rowCount) return null;
      if (!d.snappy) delete d.question; // Repeat the destination disclosure too.
      return store(c, t, m, d, { previous: row, prefix: checkIn ? 'I’m here. ' : '' });
    }
    if (!prompt.privateForm || d.question !== prompt.text) return close(expired);
    if (m.replyTo && m.replyTo !== prompt.id)
      return close('That reply was to an older message. I closed this request.');
    const ask = (retry = false, prefix = '') =>
      store(c, t, m, d, { previous: row, last: prompt, retry, prefix });
    if (checkIn) return ask(false, 'I’m here. ');
    if (d.snappy?.rejectedPhone && /^(?:link|same number|it['’]?s right|that['’]?s right)[.!?]*$/i.test(text))
      return close('I won’t send it again. You can check with ' + d.spec.label + ' here 👇\n' + d.spec.url);
    if (
      d.snappy &&
      /^(?:show (?:me )?)?(?:terms(?: and privacy)?|privacy(?: policy)?|terms of service|links?)[?!. ]*$/i.test(
        text,
      )
    )
      return ask(
        false,
        'Big Way sends waitlist updates, offers and promotions. Frequency varies. Msg & data rates may apply. Opt out anytime. Snappy uses Google reCAPTCHA.\nhttps://gosnappy.io/terms-of-service.html\nhttps://gosnappy.io/privacy-policy.html\n\n',
      );
    if (
      /^(?:why(?: do (?:u|you) need (?:that|it|my (?:email|phone|name|number)))?|is (?:that|it) required|do i have to|skip)[?!. ]*$/i.test(
        text,
      )
    )
      return ask(
        false,
        d.snappy && field === 'phone'
          ? ''
          : d.spec.label + ' requires it to finish this request. You can say “cancel”. ',
      );
    if (m.voiceKey || suspicious(text) || multipleBookings(text)) return ask(true);
    const edit = correction(d, text);
    if (edit) {
      delete d.values[edit];
      if (edit === 'phone') {
        delete d.mobileProof;
        if (d.snappy) delete d.snappy.reviewPhone;
      }
      return ask();
    }
    if (!field && needsReview(d)) {
      if (!acceptsBooking(text)) return ask();
      return store(c, t, m, d, { previous: row, last: prompt, confirmed: true });
    }
    const needsNotice = d.snappy && !d.values.phone;
    const disclosed = needsNotice && wasMobileNotice(d, prompt.text);
    const ok = answerFields(d, text, m.at);
    if (d.spec.published && d.values.service && !supportedService(d.values.service))
      return close(
        'I can’t verify that service. Please finish directly on the site. Nothing was sent.\n' + d.spec.url,
      );
    if (needsNotice && d.snappy && d.values.phone) {
      if (!disclosed) {
        delete d.values.phone;
        return ask();
      }
      d.mobileProof = { id: prompt.id, text: prompt.text, source: m.id };
      if (await differentMobile(c, t, actor, d.values.phone)) d.snappy.reviewPhone = true;
      else delete d.snappy.reviewPhone;
    }
    return ask(!ok);
  }
  if (continuationOnly) return m.replyTo ? null : undefined;
  const agentEnabled =
    process.env.HUGO_WEB_AGENT === '1' &&
    process.env.HUGO_WEB_ENABLED === '1' &&
    fresh &&
    !m.voiceKey &&
    !t.is_group &&
    isMetaChat(t.id) &&
    metaMode() === 'active' &&
    !!t.meta_recipient;
  if (agentEnabled) {
    const prior =
      last?.senderId === 'owner' &&
      last.browserPage &&
      (!m.replyTo || m.replyTo === last.id) &&
      Date.parse(m.at) - Date.parse(last.at) < 300000
        ? last
        : undefined;
    const live = liveRequest(text, prior?.browserPage);
    if (live) {
      if (!(await admit())) return null;
      const url = live.url;
      if (!url) return safeReply('Which site? Send one public link without account details.');
      if (!(await admitBrowser(t, actor))) return safeReply(await browserLimitReply(t, actor));
      return {
        sources: prior && !text.includes('://') ? [prior.id] : [],
        run: async () => {
          const answer = await bookingHelp(url, {}, true);
          return async () => answer;
        },
      };
    }
  }
  if (agentEnabled && linksEnabled()) {
    if (/^hugo check test order[.!?]?$/i.test(m.text.trim()) && canTestOrder(t.id)) {
      if (!(await admit())) return null;
      const order = await latestTestOrder(c, actor, t.id);
      if (!order) return safeReply('I couldn’t find a recent test order in this chat.');
      return {
        sources: [],
        run: async () => {
          const reply = await checkTestOrder(order, t.id, transport?.testOrderStatus);
          return async () => safeReply(reply);
        },
      };
    }
    const quote = pickupQuote(text);
    if (quote) return (await admit()) ? preparePickup(c, t.id, m.id, m.senderId, quote) : null;
    const payment = paymentRequest(m, t, last);
    if (payment) {
      if (!(await admit())) return null;
      if (!payment.url) return safeReply(payment.question!);
      const url = payment.url;
      return {
        sources: [],
        run: async () => {
          const result = await invitePayment(url, t, actor, m.id);
          return async () => ({ ...result, omitQuote: true });
        },
      };
    }
    if (pickupRequest(text, actor)) return (await admit()) ? pickup() : null;
    // This fixed private probe reads the real branch. It has no submission
    // capability, contact input, payment path or customer email destination.
    if (allowedTestChat(t.id) && /^(?:hugo[ ,]+)?test big way receipt for 4[.!]?$/i.test(text)) {
      if (!(await admit())) return null;
      const branch = bigWayBranches.find((b) => b[2] === 5065)!;
      const url = branchURL(branch);
      if (!enabledBranch(url)) return safeReply('Big Way is offline. No one joined the waitlist.');
      if (!(await admitBrowser(t, actor))) return safeReply(await browserLimitReply(t, actor));
      return {
        sources: [],
        run: async () => {
          const preview = await (
            await waitlistBrowser(transport)
          )
            .inspectSnappy(url, branch[1])
            .catch(() => undefined);
          return async () =>
            preview?.fingerprint && allowedTestChat(t.id) && enabledBranch(url)
              ? {
                  ...safeReply('Big Way Coquitlam · party of 4. Test only. No one joined the waitlist.'),
                  receiptPreview: true,
                }
              : safeReply('I couldn’t verify the Big Way page. No one joined the waitlist.');
        },
      };
    }
    const test = beginTestOrder(m.text, t.id);
    if (test) return (await admit()) ? persistLink(c, test) : null;
    const product = productLink(text);
    const named = !product && process.env.HUGO_GUEST_CARTS !== '0' ? namedProduct(text) : undefined;
    if (product || named) {
      if (!(await admit())) return null;
      return {
        sources: [],
        run: async () => {
          const order = product ?? (named && (await locateItem(named).catch(() => undefined)));
          if (!order)
            return async () =>
              safeReply(
                `I couldn’t match that exact item. Can you send “buy ${named?.quantity ?? 1} of” followed by the product link?`,
              );
          const result = await fillCart(order).catch(() => ({
            text: 'I couldn’t verify that item. Nothing ordered.',
          }));
          return async (client) => safeReply(await shareCart(client, t.id, m.id, m.senderId, result));
        },
      };
    }
    const testPage = guestRequestURL(text);
    if (!practiceAllowed(testPage, t))
      return safeReply('That’s a private practice site. Send the business’s public booking link instead.');
  }
  // Public Cal.com events have their own read budget. A calendar API
  // request must not consume one of the customer's cloud browser sessions.
  function calendarSearch(instruction: string, calendarURL: string, initial?: Message): FormSearch {
    return {
      sources: initial ? [initial.id] : [],
      run: async () => {
        const result = await startLinked(
          instruction,
          initial?.at ?? m.at,
          timeZone,
          async () => {
            throw Error('Unexpected website');
          },
          transport?.linked,
        );
        return (client) =>
          persistLink(
            client,
            result ?? {
              text: 'I couldn’t match that request to a single appointment. Nothing booked.\n' + calendarURL,
            },
            initial?.id,
          );
      },
    };
  }
  const calendarURL =
    agentEnabled && linksEnabled() && wantsAction(text) && !privateDetails(text) && calLink(text);
  if (
    calendarURL &&
    !multipleBookings(text) &&
    !suspicious(text) &&
    serviceIntent(text)?.kind !== 'sensitive'
  )
    return (await admit()) ? calendarSearch(text, calendarURL) : null;
  if (fresh && !m.voiceKey && combinedCut(text)) {
    if (!(await admit())) return null;
    return safeReply('I can only check one service at a time. Can you send just the one you want first?');
  }
  if (
    process.env.HUGO_CONCIERGE === '1' &&
    fresh &&
    !m.voiceKey &&
    !t.is_group &&
    isMetaChat(t.id) &&
    !privateDetails(text) &&
    !suspicious(text) &&
    !multipleBookings(text)
  ) {
    const context = m.replyTo ? recent.filter((h) => h.id === m.replyTo) : recent;
    const cancellation = await startWebCancel(c, t, m, text, recent, actor);
    if (cancellation) return saveCancellation(cancellation);
    const reminder = bookingReminder(text, context.at(-1));
    if (reminder)
      return (await admit())
        ? scheduleChatReminder(c, t, m, { action: reminder }, timeZone, new Date().toISOString())
        : null;
    const follow =
      reviewedAddress(text) ?? phoneFollowUp(text, context.at(-1)) ?? manageBooking(text, context);
    if (follow) return (await admit()) ? safeReply(follow) : null;
    const named = agentEnabled && linksEnabled() && namedAgent(text);
    if (named && guestRequestURL(named.instruction) === named.url) {
      if (!(await admit())) return null;
      if (!(await admitBrowser(t, actor))) return safeReply(await browserLimitReply(t, actor));
      return {
        sources: [],
        run: async () => {
          const read = guestReader(named.url, documentTransport(transport));
          const linked = await startLinked(named.instruction, m.at, timeZone, read, transport?.linked);
          return (client) =>
            persistLink(
              client,
              linked ?? {
                text: 'I couldn’t verify a time. Nothing booked. You can check here.\n' + named.url,
              },
            );
        },
      };
    }
    const route = bookingRoute(text);
    if (route?.method === 'browser')
      return (await admit()) ? haircut(undefined, undefined, route.plan) : null;
    if (route?.method === 'phone') return (await admit()) ? haircut(undefined, route.phone) : null;
    if (route?.method === 'salon') return (await admit()) ? haircut() : null;
    let partner = mealMeSearch(text) ?? partnerRequest(text, m.at);
    if (!partner) {
      const prior =
        last?.senderId === 'owner' &&
        (!m.replyTo || m.replyTo === last.id) &&
        Date.parse(m.at) >= Date.parse(last.at) &&
        Date.parse(m.at) - Date.parse(last.at) < 300000
          ? last.text
          : undefined;
      const takeout = providerHandoff(text) ?? (agentEnabled ? takeoutMenu(text, prior) : undefined);
      if (takeout && typeof takeout !== 'string') partner = takeout;
      const handoff = typeof takeout === 'string' ? takeout : !partner && purchaseHandoff(text);
      if (handoff) return (await admit()) ? safeReply(handoff) : null;
    }
    const lookupJob = partner ?? travelRequest(text, m.at) ?? placeSearch(text);
    if (lookupJob) {
      if (!(await admit())) return null;
      return {
        sources: [],
        run: async () => {
          const answer = (await admitBrowser(t, actor))
            ? await lookupJob.search().catch(() => 'I couldn’t check that just now. Nothing booked.')
            : await browserLimitReply(t, actor, 'search');
          return async () => safeReply(answer);
        },
      };
    }
  }
  if (
    fresh &&
    !m.voiceKey &&
    !privateDetails(text) &&
    (t.is_group || isMetaChat(t.id)) &&
    haircutRequest(text)
  ) {
    if (!(await admit())) return null;
    if (t.is_group) return safeReply('DM me the haircut request so your details stay private.');
    return haircut();
  }
  if (
    !t.is_group &&
    (last?.privateForm || (m.replyTo && recent.some((x) => x.id === m.replyTo && x.privateForm))) &&
    (!intent(text) || privateDetails(text) || m.voiceKey)
  ) {
    return fresh && (await admit()) ? safeReply(expired) : null;
  }
  if (!fresh || m.voiceKey || suspicious(text) || multipleBookings(text) || privateDetails(text)) return;
  const prior =
    (!t.is_group || isBranchQuestion(last?.text)) &&
    last?.senderId === 'owner' &&
    (!m.replyTo || m.replyTo === last.id) &&
    Date.parse(m.at) - Date.parse(last.at) < 300000
      ? last.text
      : undefined;
  const previous = recent.at(-2);
  const lead =
    prior &&
    previous?.senderId === m.senderId &&
    previous.id === last?.replyTo &&
    Date.parse(m.at) - Date.parse(previous.at) < 300000
      ? previous
      : undefined;
  const link = /https?:\/\/|www\./i.test(text);
  const priorKind = (Object.keys(requestLink) as FormSpec['button'][]).find((k) => requestLink[k] === prior);
  const selecting = prior === choosePlace && /^[\p{L}\d &'’.-]{2,75}$/u.test(text);
  const url = link ? bookingPageURL(text) : undefined;
  const branchLead = isBranchQuestion(prior) && branchSelection(text) ? lead : undefined;
  const appointment = serviceIntent(text);
  const service = appointment?.kind;
  const readOnly = service === 'sensitive' || (link && isServicePrompt(prior));
  const join = !readOnly && (!link || url) ? joinRequest(text, branchLead, url) : undefined;
  const kind =
    service || readOnly
      ? 'Book appointment'
      : (intent(text) ?? (link ? priorKind : selecting ? 'Join waitlist' : undefined));
  const followUp = ((link && priorKind === kind) || selecting) && !intent(text);
  const initialText = lead && (addressedText(lead.text, botHandle() ?? 'hugo') ?? lead.text);
  const initialAction = initialText && wantsAction(initialText);
  const action = wantsAction(text) || (followUp && initialAction);
  if (cancel.test(text)) return;
  if (join && (kind || branchLead || action)) {
    if (!(await admit())) return null;
    if (!(branchLead ? initialAction : action) || !enabledBranch(join.spec.url))
      return safeReply(join.handoff);
    const size = partyCount(join.request);
    const max = snappyPartyLimit(join.spec.url);
    if (size && Number(size) > max)
      return safeReply(
        join.spec.label +
          ' takes up to ' +
          max +
          ' online. Check with the restaurant about a larger party.\n' +
          join.spec.url,
      );
    if (t.is_group) {
      if (!directMessages()) return safeReply(join.handoff);
      const request = 'join ' + join.spec.label + ' waitlist' + (size ? ' for ' + size : '');
      return safeReply(join.place + ', gotcha. Can you DM me “' + request + '”?');
    }
    const preview = branchLead && last ? takePreview(t.id, last.id, join.spec.url) : undefined;
    if (!preview && !(await admitBrowser(t, actor)))
      return safeReply((await browserLimitReply(t, actor)) + ' ' + join.handoff);
    try {
      const { fingerprint, waiting } = await (preview ??
        (await waitlistBrowser(transport)).inspectSnappy(join.spec.url, join.street));
      const d: FormDraft = {
        spec: join.spec,
        snappy: { street: join.street, place: join.place, engine: waitlistEngine()!, waiting },
        fingerprint,
        fields: ['partySize', 'name', 'phone'],
        partySize: { min: 1, max },
        values: {},
      };
      seedFields(d, join.request, m.at);
      return store(c, t, m, d, { lead: branchLead });
    } catch {
      return safeReply(join.handoff);
    }
  }
  const beginIntake = async () => {
    if (link || !agentEnabled || !linksEnabled()) return;
    const answer = tableIntake(text, m.at, timeZone);
    if (answer) return (await admit()) ? persistLink(c, answer) : null;
  };
  if (!kind) return beginIntake();
  if (isBigWay(text) && !link) {
    if (selecting && (await admit())) return safeReply(bigWayAnswer(text));
    return;
  }
  // Medical appointments and links shared in response to a read-only
  // handoff prompt must never enter the merchant checkout path.
  const matches = readOnly
    ? []
    : destinations().filter(
        (s) => s.button === kind && (link ? s.url === url?.href : matchName(text, s.label)),
      );
  if (service && !link && !matches.length && !t.is_group) {
    if (!(await admit())) return null;
    if (agentEnabled && linksEnabled() && action && appointment?.label) {
      const answer = serviceIntake(text, m.at, timeZone);
      if (answer) return persistLink(c, answer);
    }
    return safeReply(servicePrompt(service === 'sensitive'));
  }
  if (!matches.length && !link && kind === 'Reserve') return beginIntake();
  if (!(await admit())) return null;
  if (link && !url)
    return safeReply('Can you send one public HTTPS booking link without any login or personal details?');
  if (matches.length > 1) return safeReply(requestLink[kind]);
  const spec = matches[0];
  if (!spec && !url) {
    if (
      kind === 'Join waitlist' &&
      !selecting &&
      /^(?:(?:can|could) (?:you|u) )?(?:please )?(?:(?:join|put|add|get) (?:me |us )?(?:on |to )?(?:the |a )?)?wait ?list[.!?]*$/i.test(
        text,
      )
    )
      return { ...safeReply(choosePlace), awaitingSite: t.is_group ? undefined : true };
    if (t.is_group)
      return safeReply(
        directMessages()
          ? 'DM me the booking link so we can keep your details private.'
          : 'Finish on the site so your details stay private.',
      );
    return { ...safeReply(requestLink[kind]), awaitingSite: true };
  }
  const privateHandoff = () =>
    safeReply(
      directMessages()
        ? 'DM me that request so we can keep your details private.'
        : 'Finish on the site so your details stay private.',
    );
  if (t.is_group && !spec) return privateHandoff();
  if (spec && !action)
    return safeReply('Here’s the page for ' + spec.label + '. I haven’t submitted anything.\n' + spec.url);
  // A bare event URL may answer Hugo's own appointment-link prompt. Bind
  // both messages to the eventual approval and retain the original clock.
  if (
    agentEnabled &&
    linksEnabled() &&
    !spec &&
    !readOnly &&
    kind === 'Book appointment' &&
    followUp &&
    lead &&
    initialText &&
    initialAction &&
    calLink(text)
  ) {
    if (
      text !== url?.href ||
      !last ||
      Date.parse(lead.at) > Date.parse(last.at) ||
      Date.parse(last.at) > Date.parse(m.at) ||
      privateDetails(initialText) ||
      serviceIntent(initialText)?.kind === 'sensitive'
    )
      return safeReply('I couldn’t match that to a single public appointment link. Nothing booked.');
    return calendarSearch(initialText.replace(/[.!?]+$/, '') + ' ' + text, text, lead);
  }
  if (process.env.HUGO_WEB_ENABLED !== '1')
    return safeReply('My browser isn’t connected right now. I haven’t opened anything.');
  if (!(await admitBrowser(t, actor))) return safeReply(await browserLimitReply(t, actor));
  try {
    if (
      !spec &&
      agentEnabled &&
      !readOnly &&
      url &&
      !url.search &&
      (kind === 'Reserve' || kind === 'Book appointment' || (action && canUsePublishedForm(t, url.href)))
    ) {
      const read = documentTransport(transport);
      return {
        sources: followUp && lead ? [lead.id] : [],
        run: async () => {
          // Share this read with ordinary navigation, only on this turn.
          // An unrecognized page must keep the existing read-only handoff.
          const reader = guestReader(url.href, read);
          if (
            action &&
            linksEnabled() &&
            guestRequestURL(text) === url.href &&
            calendarProvider(url.href) !== setmoreProvider
          ) {
            const linked = await startLinked(text, m.at, timeZone, reader, transport?.linked);
            if (linked) return (client) => persistLink(client, linked);
          }
          if (
            action &&
            (!followUp ||
              (lead &&
                last &&
                (text === url.href || text + '/' === url.href) &&
                Date.parse(lead.at) <= Date.parse(last.at) &&
                Date.parse(last.at) <= Date.parse(m.at)))
          ) {
            const initial = followUp ? lead : undefined;
            const draft = await publishedDraft(
              t,
              url,
              kind,
              reader,
              initial ? initialText! : text,
              initial?.at ?? m.at,
              timeZone,
            );
            if (draft)
              return async (client) => {
                if ((await lookup(client, t, m.senderId)) || !canUsePublishedForm(t, url.href)) return null;
                return store(client, t, m, draft, { lead: initial });
              };
          }
          if (kind === 'Sign up' || kind === 'Join waitlist') {
            const answer = await inspectBookingPage(url, reader).catch(() => unsupported);
            return async () => safeReply(answer);
          }
          const answer = await bookingHelp(url, {
            read: reader,
            service: appointment?.label,
            goal: /\b(?:availability|openings|times)\b/i.test(text) ? 'availability' : 'booking',
          });
          return async () => answer;
        },
      };
    }
    if (!spec) return safeReply(await inspectBookingPage(url!, documentTransport(transport)));
    const form = await inspectForm(spec, documentTransport(transport));
    const d: FormDraft = { ...form, spec, values: {} };
    if (t.is_group && needsPrivacy(d)) return privateHandoff();
    const initial = followUp ? lead : undefined;
    if (initial) seedFields(d, initial.text, initial.at);
    seedFields(d, text, m.at);
    await prepareContact(c, t, d, actor);
    return store(c, t, m, d, { lead: initial });
  } catch {
    return safeReply(unsupported + (spec ? '\n' + spec.url : ''));
  }
}

async function metaDraft(c: PoolClient, t: Thread, source: string, marker: NonNullable<BotReply['form']>) {
  if (
    scope() !== 'bot' ||
    metaMode() !== 'active' ||
    !isMetaChat(t.id) ||
    t.is_group ||
    !t.meta_recipient ||
    !t.bot_approved ||
    !t.selected ||
    t.muted ||
    t.stopped ||
    !marker.sender ||
    t.direct_peer !== marker.sender
  )
    return;
  const row = await lookup(c, t, marker.sender);
  if (!row || marker.id !== row.id || row.sources.at(-1) !== source) return;
  const d = open<Draft>(binding(t, row.id), row.payload);
  if (marker.submit !== !!d.delivery) return;
  // Each signed turn gets exactly one mark in this DM. Edits/deletions
  // permanently clear its digest and invalidate the entire draft.
  const marks = await c.query(
    'SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=ANY($2::text[]) AND digest IS NOT NULL AND recorded_at >= $3',
    [t.id, row.sources, t.started_at],
  );
  if (!valid(row, t, d) || marks.rowCount !== row.sources.length) {
    await remove(c, row.id);
    return;
  }
  return d;
}

// After metaRecipient has verified the peer and message window, a signed
// inbound DM is enough evidence to ask a question. Never use this path to
// authorize a submission, which still requires a live read of the chat.
export async function checkedMetaFormQuestion(
  c: PoolClient,
  t: Thread,
  source: string,
  marker: NonNullable<BotReply['form']>,
  text: string,
): Promise<boolean> {
  if (marker.submit !== false) return false;
  const d = await metaDraft(c, t, source, marker);
  return (
    !!d?.question &&
    d.question === text &&
    (isCancellation(d) || isSalon(d) || isLinked(d) || needsReview(d) || !!missingField(d))
  );
}

// Only before a submission attempt. A failed history read must not retain
// private answers or close a newer request that replaced the failed one.
export async function clearMetaFormAttempt(
  c: PoolClient,
  t: Thread,
  source: string,
  marker: NonNullable<BotReply['form']>,
): Promise<boolean> {
  if (marker.submit !== true || !(await metaDraft(c, t, source, marker))) return false;
  return (await remove(c, marker.id)).rowCount === 1;
}

// Only the durable delivery claim may submit. Recheck the exact request,
// required answers and last delivered question against the live chat.
export async function checkedFormReply(
  c: PoolClient,
  t: Thread,
  source: string,
  marker: NonNullable<BotReply['form']>,
  recent: RemoteMessage[],
  transport?: FormTransport,
  recordReceipt?: ReceiptRecorder,
): Promise<
  boolean | string | { text: string; appointment: Appointment } | { text: string; correction: true }
> {
  if (
    !marker.sender ||
    scope() !== 'bot' ||
    (!t.is_group && (!directMessages() || t.direct_peer !== marker.sender))
  )
    return false;
  const row = await lookup(c, t, marker.sender);
  if (!row || marker.id !== row.id || row.sources.at(-1) !== source) return false;
  const d = open<Draft>(binding(t, row.id), row.payload);
  const clear = async (result: string | false) => {
    await remove(c, row.id);
    return result;
  };
  if (
    !valid(row, t, d) ||
    marker.submit !== !!d.delivery ||
    (t.is_group && (isCancellation(d) || isSalon(d) || isLinked(d) || needsPrivacy(d)))
  )
    return clear(false);
  const marks = await c.query<{ message_id: string; digest: string | null }>(
    'SELECT message_id,digest FROM message_marks WHERE chat_id=$1 AND message_id=ANY($2::text[])',
    [t.id, row.sources],
  );
  const chat = recent.filter((m) => m.chatId === t.id && Date.parse(m.at) >= +t.started_at);
  const unchanged = row.sources.every((id) => {
    const matches = chat.filter((m) => m.id === id);
    const [m] = matches;
    return (
      matches.length === 1 &&
      !m.self &&
      mac('participant', JSON.stringify([t.id, m.senderId])) === marker.sender &&
      marks.rows.some((mark) => mark.message_id === id && mark.digest === mac('content', m.text))
    );
  });
  if (!unchanged) return clear(false);
  if (!marker.submit)
    return (
      !!d.question && (isCancellation(d) || isSalon(d) || isLinked(d) || needsReview(d) || !!missingField(d))
    );
  const answer = chat.find((m) => m.id === source)!;
  const prompt = d.delivery?.prompt;
  const sent = prompt && chat.find((m) => m.self && m.id === prompt.id);
  const cutoff = Date.parse(sent?.at ?? answer.at);
  const latest = Date.parse(answer.at);
  if (
    (prompt && (!sent || sent.text !== prompt.text || (answer.replyTo && answer.replyTo !== sent.id))) ||
    (!prompt && (isCancellation(d) || isSalon(d) || isLinked(d) || needsPrivacy(d) || d.snappy)) ||
    !Number.isFinite(cutoff) ||
    cutoff > latest ||
    latest > Date.now() + 5000 ||
    chat.some(
      (m) =>
        m.id !== source &&
        m.id !== sent?.id &&
        Date.parse(m.at) > cutoff &&
        !(Date.parse(m.at) >= latest && !m.self && thanks(m.text)) &&
        (!t.is_group || (!m.self && m.senderId === answer.senderId)),
    ) ||
    Date.now() - latest > 90000 ||
    (!isCancellation(d) &&
      !isSalon(d) &&
      !isLinked(d) &&
      (missingField(d) || !validSlot(d, new Date().toISOString())))
  )
    return clear('I couldn’t verify the latest details, so I didn’t submit anything.');
  const beforeFill = async () =>
    Date.now() - latest < 90000 &&
    valid(row, t, d) &&
    (isCancellation(d) || isSalon(d) || isLinked(d) || validSlot(d, new Date().toISOString())) &&
    !(await c.query(pendingFor('$1') + ' LIMIT 1', [t.id])).rowCount;
  const actor = mac('reservation-actor', answer.senderId);
  if (isCancellation(d)) {
    if (row.sources.length !== 2 || row.sources[0] !== d.request.id || source !== d.delivery?.approval)
      return clear(false);
    return clear(await finishWebCancel(c, t, d, actor, chat, beforeFill, documentTransport(transport)));
  }
  if (isLinked(d)) {
    if (d.kind === 'pickup') {
      if (!d.delivery || d.delivery.approval !== source || row.sources.length < 2) return clear(false);
      return clear(await finishPickup(d, actor, (id, key) => claimPayment(id, actor, t.id, key), beforeFill));
    }
    if (d.kind === 'table-intake' || d.kind === 'service-intake') return clear(false);
    if (d.kind === 'test-order') {
      if (
        !d.delivery ||
        d.delivery.approval !== source ||
        row.sources.length !== 2 ||
        !acceptsBooking(addressedText(answer.text, botHandle() ?? 'hugo') ?? answer.text)
      )
        return clear(false);
      return clear(await finishTestOrder(d, row.id, actor, t.id, beforeFill, transport?.testOrder));
    }
    if (
      !d.delivery ||
      d.delivery.approval !== source ||
      row.sources.length < 2 ||
      !parseSalonTurn(addressedText(answer.text, botHandle() ?? 'hugo') ?? answer.text, answer.at, d.zone, {
        expect: 'confirm',
      }).confirm
    )
      return clear(false);
    const stillApproved = async () =>
      (await beforeFill()) &&
      (!d.profileRevision || (await readPreferences(c, actor))?.revision === d.profileRevision);
    if (d.profileRevision && !(await stillApproved())) return clear(profileChanged);
    return clear(await finishLinked(d, row.id, actor, t.id, stillApproved, transport?.linked, recordReceipt));
  }
  const stillCurrent = async () =>
    (await beforeFill()) && (!d.saved || (await readPreferences(c, actor))?.revision === d.saved.revision);
  if (isSalon(d)) {
    if (d.saved) {
      const preferences = await readPreferences(c, actor);
      if (!preferences || d.saved.revision !== preferences.revision) return clear(profileChanged);
      if (d.saved.name || d.saved.phone) {
        if (d.expect !== 'confirm') return clear(false);
        d.contact ??= {};
        if (d.saved.name) d.contact.name ??= preferences.name;
        if (d.saved.phone) d.contact.phone ??= preferences.phone;
      }
    }
    if (d.phonePlan) {
      const { party, place, service, date, time } = d.phonePlan;
      if (!d.contact?.name || !date || !time || !party || !(await stillCurrent())) return clear(false);
      return clear(
        await queueCall(
          c,
          t,
          row.id,
          {
            destination: d.phonePlan.destination,
            actor,
            peer: marker.sender,
            sources: row.sources,
            revision: d.saved?.revision,
            addCalendar: d.addCalendar,
            request: { name: d.contact.name, party, date, time, place, service },
          },
          transport?.concierge,
        ),
      );
    }
    return clear(
      await finishSalonBooking(d, row.id, actor, t, stillCurrent, transport?.salon, recordReceipt),
    );
  }
  if (d.snappy) {
    // A number can arrive before the rest of the details. Bind it to
    // the disclosure that actually preceded it, even after later questions.
    const proof = d.mobileProof;
    const notice = proof && chat.find((m) => m.self && m.id === proof.id);
    const phone = proof && chat.find((m) => m.id === proof.source);
    if (
      !proof ||
      !notice ||
      !phone ||
      !d.values.phone ||
      (d.snappy.reviewPhone
        ? !prompt ||
          phone.id === source ||
          Date.parse(phone.at) > cutoff ||
          !prompt.text.endsWith(chatVoice(formPrompt(d))) ||
          !acceptsBooking(addressedText(answer.text, botHandle() ?? 'hugo') ?? answer.text)
        : await differentMobile(c, t, actor, d.values.phone)) ||
      !row.sources.includes(phone.id) ||
      notice.text !== proof.text ||
      !wasMobileNotice(d, notice.text) ||
      (phone.replyTo && phone.replyTo !== notice.id) ||
      !(Date.parse(notice.at) <= Date.parse(phone.at) && Date.parse(phone.at) <= latest) ||
      chat.some(
        (m) =>
          m.id !== phone.id &&
          Date.parse(m.at) > Date.parse(notice.at) &&
          Date.parse(m.at) < Date.parse(phone.at),
      )
    )
      return clear('I couldn’t verify the number request, so I didn’t join.');
    const phoneKey = mac('snappy-rejected', JSON.stringify([row.id, d.values.phone]));
    if (d.snappy.rejectedPhone) {
      if (phoneKey === d.snappy.rejectedPhone)
        return clear(
          'That’s the same number. I won’t send it again. Check with ' +
            d.spec.label +
            ' here 👇\n' +
            d.spec.url,
        );
      if (!(await admitBrowser(t, actor)))
        return clear((await browserLimitReply(t, actor)) + ' ' + d.spec.url);
    }
    const browser = await waitlistBrowser(transport);
    const status = await browser.submitSnappy(
      d.spec.url,
      d.snappy.street,
      d.fingerprint,
      d.values,
      { kind: 'mobile-after-notice', promptId: proof.id },
      beforeFill,
    );
    if (status === 'rejected' || status === 'invalid_mobile') {
      // One explicit replacement in this private draft. Never resubmit on
      // an acknowledgment, an unchanged number, or an ambiguous outcome.
      if (d.snappy.rejectedPhone || row.sources.length >= 14 || !(await beforeFill()))
        return clear(
          'Snappy didn’t accept the request. Please check with ' + d.spec.label + ' here 👇\n' + d.spec.url,
        );
      const lastFour = d.values.phone.slice(-4);
      delete d.values.phone;
      delete d.mobileProof;
      delete d.delivery;
      delete d.snappy.reviewPhone;
      d.snappy.rejectedPhone = phoneKey;
      d.question = correctionPrompt(d, lastFour, status === 'invalid_mobile');
      await c.query("UPDATE bot_actions SET payload=$2, updated_at=now() WHERE id=$1 AND state='draft'", [
        row.id,
        seal(binding(t, row.id), d),
      ]);
      return { text: d.question, correction: true };
    }
    if (status === 'duplicate')
      return clear(
        'Snappy says there may already be an entry. Check your texts or ask ' +
          d.spec.label +
          ' before joining again.',
      );
    if (status === 'limited')
      return clear('Snappy is limiting requests. Please check with ' + d.spec.label + ' or try later.');
    if (status === 'closed') return clear(d.spec.label + ' isn’t taking waitlist entries right now.');
    if (status === 'denied')
      return clear('Snappy declined my request. You can open their waitlist directly 👇\n' + d.spec.url);
    if (status === 'challenge' || status === 'verification') {
      const transfer =
        (await beforeFill()) &&
        (await offerWaitlist(c, t, d.spec.url, d.values, source, marks.rows, d.fingerprint));
      const reason =
        status === 'challenge'
          ? 'Snappy didn’t accept my verification.'
          : 'Snappy couldn’t finish verification. I didn’t join the waitlist.';
      if (transfer && transfer.live)
        return clear(
          'Snappy needs you to finish verification. I’ll fill in your details for ' +
            d.values.partySize +
            ' at ' +
            d.spec.label +
            '. Review them and tap Join.\n\nOpen private browser · 5 min 👇\n' +
            transfer.url,
        );
      return clear(
        transfer
          ? reason +
              ' Finish for ' +
              d.values.partySize +
              ' on your phone. Enter your last 4 digits, then tap Join on Snappy.\n\nPrivate prefill link · 5 min 👇\n' +
              transfer.url
          : reason + ' You can finish here 👇\n' + d.spec.url,
      );
    }
    if (status !== 'confirmed' && status !== 'failed')
      return clear(
        'I couldn’t verify the result. Check your texts or ask ' + d.spec.label + ' before joining again.',
      );
    if (status === 'failed')
      return clear(
        'I couldn’t verify the waitlist form. I didn’t submit your details. You can finish here 👇\n' +
          d.spec.url,
      );
    const branch = enabledBranch(d.spec.url);
    if (branch)
      recordReceipt?.({
        kind: 'snappy',
        storeId: branch[2],
        partySize: Number(d.values.partySize),
        practice: false,
        confirmedAt: new Date().toISOString(),
      });
    return clear(
      'You’re on the waitlist at ' + d.spec.label + ' for ' + d.values.partySize + '. Watch for their text.',
    );
  }
  if (
    needsReview(d) &&
    (!acceptsBooking(answer.text) || !prompt || !prompt.text.endsWith(chatVoice(formPrompt(d))))
  )
    return clear(false);
  if (d.saved) {
    const profile = await readPreferences(c, actor);
    if (!profile || d.saved.revision !== profile.revision) return clear(profileChanged);
    if (d.saved.name) d.values.name = profile.name;
    if (d.saved.phone) d.values.phone = profile.phone;
  }
  const { date, time } = d.values;
  const { button, timeZone, label } = d.spec;
  const booking = button === 'Reserve' || button === 'Book appointment';
  const startsAt = booking && date && time ? appointmentInstant(date, time, timeZone) : undefined;
  if (booking && !startsAt) return clear('I couldn’t verify the appointment time. Nothing was sent.');
  // A provider idempotency key protects one draft. A fresh DM creates a
  // different key, so claim the same actor/time as every other booking route.
  // submitForm runs this only after verifying the live form and all fields.
  let claiming = false;
  const beforeSend = async () => {
    if (claiming || !(await stillCurrent())) return false;
    if (!startsAt) return true;
    claiming = true;
    return (await claimBooking(row.id, actor, t.id, startsAt)) && (await stillCurrent());
  };
  const status = await submitForm(
    d.spec,
    d.fingerprint,
    d.values,
    row.id,
    documentTransport(transport),
    beforeSend,
  );
  if (status === 'unknown')
    return clear('I didn’t get a clear receipt. Check with ' + d.spec.label + ' before trying again.');
  if (status === 'failed' && claiming)
    return clear(
      'I didn’t send this one. There may be an earlier request for that time. Check with the venue before trying again.',
    );
  if (status === 'failed') return clear('I couldn’t verify the form again. Nothing was sent.\n' + d.spec.url);
  if (startsAt && status === 'confirmed' && (d.spec.savedDetailsFor || d.spec.publishedZone)) {
    await recordVerifiedBooking(
      recordReceipt,
      { name: label, area: undefined, timeZone },
      button === 'Reserve' ? 'Reservation' : 'Appointment',
      startsAt,
      d.values.partySize ? Number(d.values.partySize) : undefined,
    );
  }
  const text = formSummary(d);
  await remove(c, row.id);
  if (t.is_group && startsAt)
    return {
      text,
      appointment: {
        title: button === 'Reserve' ? 'Reservation' : 'Appointment',
        startsAt,
        timeZone,
        location: label,
        requester: marker.sender,
        sources: row.sources,
      },
    };
  return text;
}
