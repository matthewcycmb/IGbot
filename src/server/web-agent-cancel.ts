import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Message } from '../planner';
import type { RemoteMessage } from '../provider';
import { localZone } from '../zone';
import { bookingTimeKey } from './booking-claim';
import { chatVoice } from './chat-voice';
import { mac, open, seal } from './config';
import { conciergeVenues, type ConciergeVenue } from './concierge-browser';
import { dining } from './concierge-routing';
import { reserveBudget, type Thread } from './db';
import { enforcementActive } from './enforcement';
import { isMetaChat, metaMode } from './meta-config';
import { documentHtml } from './public-document';
import { validFormURL } from './request-form';
import { bookingReference } from './salon-types';

// Only an operator-reviewed public page on the booking origin may receive
// a reference. Never follow links from chat, search, or a receipt.
const routes = z
  .array(
    z.strictObject({
      venueId: z.string().regex(/^[\w-]{1,64}$/),
      url: z.string().refine(validFormURL),
    }),
  )
  .max(100);
function separateCancellation(venue: ConciergeVenue, endpoint: URL) {
  if (
    endpoint.origin !== new URL(venue.url).origin ||
    endpoint.pathname === '/' ||
    endpoint.href === venue.url ||
    endpoint.href === venue.submitUrl
  )
    return false;
  // With a discovered checkout there's no fixed submitUrl to compare.
  // Require a dedicated cancellation endpoint outside the guest POST grammar.
  // The operator must still approve its exact URL separately for this venue.
  return (
    !venue.discoverSubmit ||
    /\/(?:cancel(?:lation|[-_](?:booking|appointment|reservation))?|(?:booking|appointment|reservation)[-_]cancel(?:lation)?)\/?$/i.test(
      endpoint.pathname,
    )
  );
}
function destination(venueId: string) {
  if (metaMode() !== 'active' || process.env.HUGO_CONCIERGE !== '1') return;
  const raw = process.env.HUGO_CANCEL_VENUES;
  if (!raw || raw.length > 50000) return;
  try {
    const entries = routes.parse(JSON.parse(raw));
    const matches = entries.filter((v) => v.venueId === venueId);
    const venue = conciergeVenues().find((v) => v.id === venueId);
    if (!venue || matches.length !== 1) return;
    const url = new URL(matches[0].url);
    if (url.href !== matches[0].url || !separateCancellation(venue, url)) return;
    return { venue, url: url.href };
  } catch {
    return;
  }
}
type Site = NonNullable<ReturnType<typeof destination>>;
const chatKey = (chat: string) => mac('reservation-chat', chat);
const evidence = (site: Site, actor: string, chat: string, at: number, reference: string) =>
  mac('booking-cancel-proof', JSON.stringify([site, actor, chat, at, reference]));
type Proof = { at: number; venueId: string; proof: string };

// Upgrade only an actual browser booking's existing slot claim. Neither
// the human-readable DM nor a user-supplied confirmation code authorizes
// disclosure. Legacy claims, unverified writes and other providers lack proof.
export async function bindWebBooking(
  id: string,
  actor: string,
  chat: string,
  venue: ConciergeVenue,
  start: string,
  reference: string,
) {
  const site = destination(venue.id);
  const at = Date.parse(start);
  if (
    !site ||
    !isDeepStrictEqual(venue, site.venue) ||
    !isMetaChat(chat) ||
    !bookingReference(reference) ||
    !(at > Date.now())
  )
    return;
  await reserveBudget('browser', async (c) => {
    const row = (
      await c.query<{ slot: Buffer }>(
        "SELECT slot FROM bot_booking_attempts WHERE action_id=$1 AND phase='submit' AND actor_key=$2 AND chat_key=$3 AND source_key=$4 FOR UPDATE",
        [id, actor, chatKey(chat), bookingTimeKey(actor, start)],
      )
    ).rows[0];
    const binding = 'booking-time:' + id;
    if (!row || open<unknown>(binding, row.slot) !== at) return;
    const proof: Proof = { at, venueId: venue.id, proof: evidence(site, actor, chat, at, reference) };
    await c.query("UPDATE bot_booking_attempts SET slot=$2 WHERE action_id=$1 AND phase='submit'", [
      id,
      seal(binding, proof),
    ]);
  });
}

export type WebCancelDraft = {
  kind: 'web-cancel';
  saved?: never;
  actor: string;
  chat: string;
  peer: string;
  bookingId: string;
  proof: Proof;
  reference: string;
  receipt: { id: string; text: string; source: string };
  request: { id: string; at: number; digest: string };
  question: string;
  delivery?: { prompt: { id: string; text: string }; approval: string; at: number };
};
function privatePeer(t: Thread, peer: string) {
  return (
    isMetaChat(t.id) &&
    !t.is_group &&
    !!t.meta_recipient &&
    t.direct_peer === peer &&
    t.bot_approved &&
    t.selected &&
    !t.stopped &&
    !t.muted
  );
}
const approval = /^yes, cancel$/i;
const clean = (text: string) => text.toLowerCase().replaceAll('’', "'").trim().replace(/ +/g, ' ');
const end =
  /\. Confirmation #([\w-]{1,64})\.(?: Added to your calendar\.| I couldn’t verify the calendar entry\.)?$/u;
function offer(site: Site, proof: Proof, receipt: string) {
  const v = site.venue;
  const subject = dining(v.service)
    ? /^Booked! (Table for [1-9]\d?) at /.exec(receipt)?.[1]
    : v.service[0].toUpperCase() + v.service.slice(1);
  if (!subject) return;
  const date = new Date(proof.at);
  const timeZone = localZone(v.timeZone, date.toISOString());
  const day = date.toLocaleDateString('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const hour = date
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .replace(':00', '')
    .replace(/\s/g, '')
    .toLowerCase();
  const label = subject + ' at ' + v.name + ' in ' + v.area + ' on ' + day + ' at ' + hour;
  const staff = v.staff ? ' with ' + v.staff : '';
  const details = receipt
    .replace(end, '')
    .replace(/ for \$\d{1,4}(?:\.\d\d)? (CAD|USD)(?= with |$)/, (price, currency) =>
      currency === v.currency ? '' : price,
    );
  if (details !== 'Booked! ' + label + staff) return;
  return chatVoice(
    'Cancel ' + label + staff + '? Reply “yes, cancel” within 2 minutes. I’ll only cancel if it’s free.',
  );
}

function target(d: WebCancelDraft, t: Thread) {
  const now = Date.now();
  if (
    d.chat !== t.id ||
    !privatePeer(t, d.peer) ||
    !bookingReference(d.reference) ||
    !d.receipt?.source ||
    end.exec(d.receipt.text)?.[1] !== d.reference ||
    !d.proof?.proof ||
    !(d.proof.at > now) ||
    !d.request?.id ||
    !(d.request.at >= +t.started_at && d.request.at <= now + 5000 && now - d.request.at < 300000)
  )
    return;
  const site = destination(d.proof.venueId);
  if (
    !site ||
    d.proof.proof !== evidence(site, d.actor, d.chat, d.proof.at, d.reference) ||
    offer(site, d.proof, d.receipt.text) !== d.question
  )
    return;
  return site;
}
export const validWebCancel = (d: WebCancelDraft, t: Thread) => !!target(d, t);

async function sent(c: PoolClient, chat: string, source: string, provider: string, text: string) {
  const result = await c.query(
    "SELECT 1 FROM deliveries WHERE chat_id=$1 AND plan_id=$2 AND provider_id=$3 AND digest=$4 AND kind='reply' AND status='sent' AND attempted_at>clock_timestamp()-interval '24 hours'",
    [chat, source, provider, mac('outbound', text)],
  );
  return result.rowCount === 1;
}

export async function startWebCancel(
  c: PoolClient,
  t: Thread,
  m: Message,
  text: string,
  recent: Message[],
  actor: string,
): Promise<WebCancelDraft | undefined> {
  if (!process.env.HUGO_CANCEL_VENUES || !privatePeer(t, m.senderId) || m.voiceKey || text.length > 200)
    return;
  const request =
    /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|will|would) (?:u|you) |i (?:want|need) to )?(?:(?:please|pls) )?cancel (.+?)(?: (?:please|pls))?[.!?]?$/.exec(
      clean(text),
    );
  if (!request) return;
  const receipts = recent
    .slice(-20)
    .filter(
      (r) =>
        r.senderId === 'owner' &&
        !r.privateForm &&
        /^(?:Booked! |Got you a |Your (?:reservation|appointment) is confirmed)/.test(r.text) &&
        (!m.replyTo || m.replyTo === r.id),
    );
  if (receipts.length !== 1) return;
  const r = receipts[0];
  const at = Date.parse(m.at);
  const created = Date.parse(r.at);
  const reference = end.exec(r.text)?.[1];
  if (
    !r.replyTo ||
    !reference ||
    !bookingReference(reference) ||
    !(created >= +t.started_at && created <= at + 5000 && Date.now() - created < 86400000) ||
    !(await sent(c, t.id, r.replyTo, r.id, r.text))
  )
    return;
  const { rows } = await c.query<{ action_id: string; slot: Buffer }>(
    "SELECT action_id,slot FROM bot_booking_attempts WHERE actor_key=$1 AND chat_key=$2 AND phase='submit' AND source_key LIKE 'salon:%' AND source_key NOT LIKE 'salon:cancel:%' AND attempted_at>clock_timestamp()-interval '24 hours' LIMIT 51",
    [actor, chatKey(t.id)],
  );
  if (rows.length > 50) return;
  let result: WebCancelDraft | undefined;
  for (const row of rows) {
    const proof = open<Proof | number>('booking-time:' + row.action_id, row.slot);
    if (typeof proof === 'number' || !(proof.at > Date.now())) continue;
    const site = destination(proof.venueId);
    if (!site || evidence(site, actor, t.id, proof.at, reference) !== proof.proof) continue;
    const question = offer(site, proof, r.text);
    if (!question || result) return;
    const service = clean(site.venue.service);
    const nouns = dining(service)
      ? ['booking', 'reservation', 'table']
      : ['booking', 'appointment', service, service + ' appointment', service + ' class'];
    const what = request[1].replace(/^(?:my|the|that|this|our) /, '');
    const name = clean(site.venue.name);
    if (!(
      nouns.some((noun) => what === noun || what === noun + ' at ' + name || what === name + ' ' + noun) ||
      ((m.replyTo === r.id || recent.at(-1) === r) && ['it', 'this', 'that'].includes(request[1]))
    ))
      return;
    result = {
      kind: 'web-cancel',
      actor,
      chat: t.id,
      peer: m.senderId,
      bookingId: row.action_id,
      proof,
      reference,
      receipt: { id: r.id, text: r.text, source: r.replyTo },
      request: { id: m.id, at, digest: mac('content', m.text) },
      question,
    };
  }
  if (result && validWebCancel(result, t)) return result;
}

export function approveWebCancel(d: WebCancelDraft, t: Thread, m: Message, text: string, recent: Message[]) {
  const prompt = recent.at(-1);
  const at = Date.parse(m.at);
  if (
    d.delivery ||
    m.senderId !== d.peer ||
    m.voiceKey ||
    !validWebCancel(d, t) ||
    !approval.test(text.trim()) ||
    !approval.test(m.text.trim()) ||
    !prompt?.privateForm ||
    prompt.senderId !== 'owner' ||
    prompt.replyTo !== d.request.id ||
    prompt.text !== d.question ||
    (m.replyTo && m.replyTo !== prompt.id) ||
    !(
      Date.parse(prompt.at) >= d.request.at &&
      at >= Date.parse(prompt.at) &&
      at - Date.parse(prompt.at) < 120000 &&
      at <= Date.now() + 5000 &&
      Date.now() - at < 90000
    )
  )
    return false;
  d.delivery = { prompt: { id: prompt.id, text: d.question }, approval: m.id, at };
  return true;
}

// Do not run merchant JavaScript. Inspect an inert, bounded document and
// reject any controls, copy or destinations outside this cancellation flow.
const attribute = (node: Tree.Element, name: string) => node.attrs.find((a) => a.name === name)?.value;
const attributes = new Map([
  ['html', ['lang']],
  ['meta', ['charset']],
  ['form', ['action', 'method', 'enctype']],
  ['input', ['type', 'required', 'name']],
  ['button', ['type']],
]);
const layout = new Set(
  'head title body main section header h1 h2 p div span strong br label output'.split(' '),
);
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Unsupported cancellation page');
}
function inspect(source: string, venue: ConciergeVenue, receipt: boolean) {
  check(Buffer.byteLength(source) <= 128 * 1024 && source.split('<').length <= 2048);
  const tree = parse(source, {
    scriptingEnabled: false,
    onParseError(e) {
      check(e.code === 'missing-doctype');
    },
  });
  const nodes = new Map<string, Tree.Element[]>();
  const text = new Map<Tree.Element, string>();
  function walk(node: Tree.ChildNode, depth: number): string {
    check(depth < 48);
    if ('value' in node) return node.value;
    if (!('tagName' in node)) {
      check(node.nodeName === '#documentType');
      return '';
    }
    const tag = node.tagName;
    check(layout.has(tag) || attributes.has(tag));
    for (const a of node.attrs) check(!a.namespace && attributes.get(tag)?.includes(a.name));
    if (tag === 'meta') check(attribute(node, 'charset')?.toLowerCase() === 'utf-8');
    if (receipt) check(!['form', 'input', 'button', 'label'].includes(tag));
    else check(tag !== 'output');
    const list = nodes.get(tag) ?? [];
    list.push(node);
    nodes.set(tag, list);
    const content = node.childNodes
      .map((n) => walk(n, depth + 1))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    text.set(node, content);
    return content;
  }
  for (const node of tree.childNodes) walk(node, 0);
  function single(tag: string) {
    const group = nodes.get(tag);
    check(group?.length === 1);
    return group[0];
  }
  const merchant = venue.name + ', ' + venue.area;
  if (nodes.has('title')) {
    const title = text.get(single('title'));
    check(
      title === merchant ||
        title === venue.name ||
        title === (receipt ? 'Booking cancelled' : 'Cancel booking'),
    );
  }
  check(text.get(single('h1')) === merchant);
  return { single, text, merchant, body: text.get(single('body')) };
}

export function cancellationField(source: string, venue: ConciergeVenue, url: string) {
  const { single, text, merchant, body } = inspect(source, venue, false);
  const form = single('form'),
    input = single('input'),
    label = single('label'),
    button = single('button');
  const action = attribute(form, 'action');
  const endpoint = new URL(url);
  check(
    validFormURL(url) &&
      separateCancellation(venue, endpoint) &&
      (action === url || action === endpoint.pathname) &&
      attribute(form, 'method')?.toLowerCase() === 'post' &&
      (attribute(form, 'enctype') ?? 'application/x-www-form-urlencoded') ===
        'application/x-www-form-urlencoded',
  );
  check(input.parentNode === label && label.parentNode === form && button.parentNode === form);
  const field = attribute(input, 'name');
  check(
    field &&
      /^(?:booking_reference|reservation_reference|confirmation_code|reference)$/.test(field) &&
      (attribute(input, 'type') ?? 'text') === 'text' &&
      attribute(input, 'required') !== undefined,
  );
  const caption = text.get(label);
  const submit = text.get(button);
  check(caption && /^(?:Booking reference|Reservation reference|Confirmation code)$/.test(caption));
  check(
    attribute(button, 'type') === 'submit' &&
      submit &&
      /^Cancel (?:booking|reservation|appointment)$/.test(submit),
  );
  check(body === merchant + ' No cancellation fee. ' + caption + ' ' + submit);
  return field;
}

export function verifyCancellation(source: string, venue: ConciergeVenue, reference: string) {
  if (!bookingReference(reference)) return false;
  try {
    const { merchant, body, single, text } = inspect(source, venue, true);
    const status = text.get(single('output'));
    const match = status && /^(?:Booking|Reservation|Appointment) #([\w-]{1,64}) cancell?ed\.$/.exec(status);
    return !!match && match[1] === reference && body === merchant + ' ' + status;
  } catch {
    return false;
  }
}

// Commit the cancellation claim before sending. A retry after a lost
// response, transaction rollback, or worker restart must never send again.
async function claimCancellation(d: WebCancelDraft) {
  const source = 'salon:cancel:' + mac('web-cancel', JSON.stringify([d.chat, d.actor, d.bookingId]));
  const id = randomUUID();
  return reserveBudget('browser', async (c) => {
    const row = (
      await c.query<{ slot: Buffer }>(
        "SELECT slot FROM bot_booking_attempts WHERE action_id=$1 AND phase='submit' AND actor_key=$2 AND chat_key=$3 AND source_key=$4 AND attempted_at>clock_timestamp()-interval '24 hours' FOR UPDATE",
        [d.bookingId, d.actor, chatKey(d.chat), bookingTimeKey(d.actor, new Date(d.proof.at).toISOString())],
      )
    ).rows[0];
    if (!row || !isDeepStrictEqual(open<Proof>('booking-time:' + d.bookingId, row.slot), d.proof)) return;
    const result = await c.query(
      'INSERT INTO bot_booking_attempts(action_id,phase,actor_key,chat_key,source_key,slot) ' +
        "SELECT $1,'submit',$2,$3,$4,$5 WHERE NOT EXISTS(SELECT 1 FROM bot_booking_attempts WHERE source_key=$4) " +
        'AND NOT EXISTS(SELECT 1 FROM bot_enforcement) ON CONFLICT DO NOTHING',
      [id, d.actor, chatKey(d.chat), source, seal('booking-time:' + id, d.proof.at)],
    );
    if (result.rowCount === 1) return id;
  });
}

function confirmed(d: WebCancelDraft, chat: RemoteMessage[]) {
  const delivery = d.delivery;
  if (!delivery || delivery.prompt.text !== d.question) return;
  const byId = (id: string) => {
    const found = chat.filter((m) => m.id === id);
    if (found.length === 1 && found[0].chatId === d.chat && !found[0].voice) return found[0];
  };
  const receipt = byId(d.receipt.id),
    request = byId(d.request.id),
    prompt = byId(delivery.prompt.id),
    answer = byId(delivery.approval);
  if (
    !receipt?.self ||
    receipt.text !== d.receipt.text ||
    !prompt?.self ||
    prompt.text !== d.question ||
    !request ||
    request.self ||
    !answer ||
    answer.self ||
    !approval.test(answer.text.trim()) ||
    mac('content', request.text) !== d.request.digest ||
    request.senderId !== answer.senderId ||
    mac('reservation-actor', answer.senderId) !== d.actor ||
    mac('participant', JSON.stringify([d.chat, answer.senderId])) !== d.peer ||
    (answer.replyTo && answer.replyTo !== prompt.id) ||
    (request.replyTo && request.replyTo !== receipt.id)
  )
    return;
  const start = Date.parse(request.at),
    asked = Date.parse(prompt.at),
    ok = Date.parse(answer.at);
  if (
    !(
      Date.parse(receipt.at) <= start &&
      start <= asked &&
      asked <= ok &&
      ok - asked < 120000 &&
      Math.abs(start - d.request.at) < 5000 &&
      Math.abs(ok - delivery.at) < 5000 &&
      ok <= Date.now() + 5000
    ) ||
    // Graph timestamps may be rounded to seconds. The validated page
    // preserves provider order within each second, including prior turns.
    chat.indexOf(receipt) >= chat.indexOf(request) ||
    chat.at(-3) !== request ||
    chat.at(-2) !== prompt ||
    chat.at(-1) !== answer
  )
    return;
  return Math.min(asked + 120000, ok + 90000, delivery.at + 90000, d.proof.at);
}

export async function finishWebCancel(
  c: PoolClient,
  t: Thread,
  d: WebCancelDraft,
  actor: string,
  chat: RemoteMessage[],
  current: () => Promise<boolean>,
  transport: typeof documentHtml = documentHtml,
): Promise<string> {
  const stopped = 'I didn’t send a cancellation. Check with the business directly.';
  const site = target(d, t);
  if (
    !site ||
    actor !== d.actor ||
    !d.delivery ||
    ((process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test') && transport === documentHtml)
  )
    return stopped;
  const expires = confirmed(d, chat);
  if (!expires || expires <= Date.now()) return stopped;
  const { venue, url } = site;
  const unknown = 'I couldn’t verify a cancellation. Check with ' + venue.name + ' before trying again.';
  const allowed = async () =>
    (await current()) && !(await enforcementActive()) && validWebCancel(d, t) && Date.now() < expires;
  const approval = { expires, dispatched: false };
  try {
    if (
      !(await sent(c, t.id, d.receipt.source, d.receipt.id, d.receipt.text)) ||
      !(await sent(c, t.id, d.request.id, d.delivery.prompt.id, d.question)) ||
      !(await allowed())
    )
      return stopped;
    const field = cancellationField(await transport(new URL(url)), venue, url);
    if (!(await allowed())) return stopped;
    const id = await claimCancellation(d);
    if (!id) return unknown;
    if (!(await allowed())) return stopped;
    const body = new URLSearchParams({ [field]: d.reference }).toString();
    const response = await transport(new URL(url), { id, body, approval });
    if (!approval.dispatched || !verifyCancellation(response, venue, d.reference)) return unknown;
    return (
      'Cancelled your booking at ' +
      venue.name +
      '.' +
      (d.receipt.text.endsWith(' Added to your calendar.') ? ' I left your calendar entry alone.' : '')
    );
  } catch {
    return approval.dispatched ? unknown : stopped;
  }
}
