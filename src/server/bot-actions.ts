import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { Message } from '../planner';
import { ProviderError, type Unipile } from '../provider';
import { historyRetryAt } from './instagram';
import type { ActionCard } from '../shared';
import { allowed, db, owner, transaction, type Thread } from './db';
import { directMessages, equal, mac, open, PublicError, ready, scope, seal } from './config';
import { workRequest, workLabels, type Work } from './work-request';
import { executeTool, toolBinding } from './tool-connectors';
import { parseCatalog, catalogBinding, executeCatalog } from './catalog-tools';
import { reviewableTask, type ComputerTask } from './computer-request';
import { browseSite, siteReply } from './computer-web';
import { pendingFor, reconcile } from './reconcile';
import { beginTable, claimTable, likelyTable, manualTable, tableIdentity } from './booking-limits';
import { bigWayAnswer, isBigWay } from './big-way';
import { chooseTable, resolveRestaurant, venueHandoff } from './reservation-directory';
import { actionFollowUp, organizerFollowUp, tableAppointment } from './action-follow-up';
import {
  actionCue,
  cartFor,
  interpretAction,
  prepareAction,
  privateDetails,
  type Draft,
  type Interpretation,
} from './action-intent';
import {
  createActionProvider,
  verifiedResult,
  type ContactChannel,
  type ActionQuote,
  type ActionRequest,
  type ActionResult,
} from './action-provider';

type Details = {
  input: ActionRequest;
  url: string;
  manual?: boolean;
  channel?: ContactChannel;
  watchAfterMs?: number;
  operatorVerified?: boolean;
  quote?: ActionQuote;
  reference?: string;
};
type Row = {
  id: string;
  chat_id: string;
  requester: string;
  sources: string[];
  payload: Buffer;
  state: ActionCard['state'];
  created_at: Date;
  updated_at: Date;
};
type ReviewedWork =
  Work | { tool: { kind: 'browser'; task: ComputerTask }; binding: string; summary: string };
const binding = (chat: string, id: string) => 'action:' + chat + ':' + id;
const unpack = (row: Row) => open<Details | ReviewedWork>(binding(row.chat_id, row.id), row.payload);
const approval = (r: Row) =>
  mac('approve-transaction', JSON.stringify([r.id, r.chat_id, r.payload.toString('base64')]));
const resolution = (r: Row) =>
  mac('record-venue-reply', JSON.stringify([r.id, r.chat_id, r.state, r.payload.toString('base64')]));
const canResolve = (r: Row, item: Details) =>
  !!item.channel &&
  item.input.kind === 'restaurant' &&
  item.channel === item.quote?.provider &&
  !item.quote.test &&
  (r.state === 'pending' ||
    r.state === 'unknown' ||
    (r.state === 'submitting' && Date.now() - +r.updated_at >= 180_000));
const noun = { restaurant: 'table', purchase: 'order', flight: 'flight', stay: 'stay' } as const;
const active = "state IN ('draft','ready','quoted')";
const privacy = 'keep payment and personal details out of the chat. just send what you need';
const cutoff = 24 * 3600_000;

function browserBinding(task: ComputerTask) {
  if (process.env.HUGO_WEB_ENABLED !== '1' || !reviewableTask(task)) return;
  return mac('public-site-review', JSON.stringify([task.host, task.goal]));
}

function currentBinding(item: ReviewedWork) {
  if (item.tool.kind === 'browser') return browserBinding(item.tool.task);
  return item.tool.kind === 'catalog' ? catalogBinding(item.tool) : toolBinding(item.tool.kind);
}

// One encrypted request, valid for this group and source only. Approval never
// adds the domain to the registry or grants permission for a desktop session.
export async function queueBrowserReview(
  c: PoolClient,
  thread: Thread,
  latest: Message,
  task: ComputerTask,
): Promise<string> {
  const blocked = 'I can’t check this site here.';
  if (
    scope() !== 'bot' ||
    !thread.is_group ||
    !thread.bot_approved ||
    !thread.selected ||
    thread.muted ||
    thread.stopped ||
    latest.senderId === 'owner'
  )
    return blocked;
  const bound = browserBinding(task);
  if (!bound) return blocked;
  const id = randomUUID();
  const { host, goal } = task;
  const item: ReviewedWork = {
    tool: { kind: 'browser', task: { host, goal, desktop: false, needsApproval: true } },
    binding: bound,
    summary: 'https://' + host + ' · ' + goal,
  };
  const saved = await c.query(
    `INSERT INTO bot_actions(id,chat_id,requester,sources,state,payload)
     SELECT $1,$2,$3,$4,'ready',$5 FROM threads
     WHERE id=$2 AND is_group AND selected AND bot_approved AND NOT muted AND NOT stopped
       AND NOT EXISTS (SELECT FROM bot_actions WHERE chat_id=$2 AND sources && $4::text[])`,
    [id, thread.id, latest.senderId, [latest.id], seal(binding(thread.id, id), item)],
  );
  return saved.rowCount
    ? 'I’ll need private approval before I open this site. If I find the page, I’ll share the link here.'
    : blocked;
}

// Turn only the requester's own manual search into an unsent reservation
// inquiry. Read the locked request from the database, never the chat URL.
async function reservationEmail(
  c: PoolClient,
  keys: string[],
  quoted: Message | undefined,
  latest: Message,
  now: string,
) {
  const retry = 'Reply to your own recent table search so I know which restaurant you mean.';
  if (!quoted?.replyTo || quoted.senderId !== 'owner' || latest.replyTo !== quoted.id) return retry;
  const bindingId = toolBinding('email');
  if (!bindingId) return 'Gmail isn’t connected. You can still use the booking link.';
  const row = (
    await c.query<Row>(
      "SELECT * FROM bot_actions WHERE chat_id=$1 AND requester=$2 AND state='ready' AND sources[cardinality(sources)]=$3 AND created_at>now()-interval '20 minutes' FOR UPDATE",
      [...keys, quoted.replyTo],
    )
  ).rows[0];
  if (!row) return retry;
  const details = unpack(row);
  if (
    !('input' in details) ||
    !details.manual ||
    details.input.kind !== 'restaurant' ||
    !quoted.text.includes(details.url)
  )
    return retry;
  const parts = /^([^·]+) · (\d{1,2}) people · (\d{4}-\d\d-\d\d) at (\d\d:\d\d)(?: · (.+))?$/.exec(
    details.input.request,
  );
  if (!parts) return retry;
  const [, place, count, day, time, extra] = parts;
  const request = workRequest(
    '/email Table for ' +
      count +
      ' on ' +
      day +
      ' | Hi, could I reserve a table for ' +
      count +
      ' at ' +
      place +
      ' on ' +
      day +
      ' at ' +
      time +
      ' local time? ' +
      (extra ? 'We’d also like to ask about ' + extra + '. ' : '') +
      'Please let me know if it’s available. Thank you!',
    now,
  );
  if (!request || typeof request === 'string' || request.tool.kind !== 'email')
    return 'I couldn’t prepare a draft with those details. You can still use the booking link.';
  const work: Work = { tool: request.tool, binding: bindingId, summary: request.summary };
  // Replace the manual card so a replay can't generate another draft. Link
  // every human source to the same edit and deletion checks as other writes.
  await c.query('UPDATE bot_actions SET payload=$1,sources=$2,updated_at=now() WHERE id=$3', [
    seal(binding(row.chat_id, row.id), work),
    [latest.id, ...row.sources],
    row.id,
  ]);
  return 'The reservation email is ready for private review. Nothing sent or booked.';
}

export function isDraftCancellation(text: string) {
  return /^(?:cancel|drop|forget) (?:my |the )?(?:request|draft|booking request)[.!]?$/i.test(text.trim());
}

// Never touch a submitted action. Only this requester's most recent local
// draft can be dropped, even if two people are booking in the same chat.
export async function cancelDraft(c: PoolClient, thread: Thread, latest: Message) {
  const removed = await c.query(
    `DELETE FROM bot_actions WHERE id=(
      SELECT id FROM bot_actions WHERE chat_id=$1 AND requester=$2 AND ${active}
      ORDER BY created_at DESC LIMIT 1
    )`,
    [thread.id, latest.senderId],
  );
  return removed.rowCount
    ? { cancelled: true, text: 'dropped your latest request. nothing was submitted' }
    : { cancelled: false, text: 'no open draft here. check with the seller for existing bookings' };
}

export async function requestAction(
  c: PoolClient,
  thread: Thread,
  latest: Message,
  text: string,
  quoted: Message | undefined,
  now: string,
  extract: (input: Interpretation) => Promise<Draft> = interpretAction,
  localArea?: string,
  actorKey?: string,
): Promise<string | undefined> {
  if (
    !thread.bot_approved ||
    (!thread.is_group && (!directMessages() || thread.direct_peer !== latest.senderId)) ||
    thread.muted ||
    thread.stopped ||
    !thread.selected ||
    latest.senderId === 'owner' ||
    scope() !== 'bot'
  )
    return;
  if (
    /^(?:can|do) you (?:actually )?(?:book (?:a table|tables|restaurants)|make (?:a )?(?:restaurant )?(?:bookings?|reservations?))(?: for (?:me|us))?[?! .]*$/i.test(
      text.trim(),
    )
  ) {
    if (!thread.is_group)
      return 'I can find places and send you a link to finish booking. Which city or neighbourhood?';
    const route = createActionProvider('restaurant');
    if (route?.channel === 'venue-email')
      return 'I can request a table by email at Kosoo Robson, Amrut, Luppolo or Sun Bo Kong after private approval. I’ll wait for the restaurant to confirm. Which spot?';
    if (route?.channel === 'phone')
      return 'I can call select Vancouver restaurants after private approval. Which spot?';
    if (route)
      return 'I can submit a table request at connected restaurants after private approval. For other spots, I’ll send a booking link.';
    return (
      'I can look up a table and send you a booking link.' +
      (toolBinding('email') ? ' I can also draft a reservation email for review.' : '') +
      ' Direct booking isn’t connected yet.'
    );
  }
  const keys = [thread.id, latest.senderId];
  if (isDraftCancellation(text)) return (await cancelDraft(c, thread, latest)).text;
  if (
    thread.is_group &&
    /^(?:please )?draft (?:the |a |that )?(?:reservation|booking|table) (?:email|request)[.!?]*$/i.test(
      text.trim(),
    )
  )
    return reservationEmail(c, keys, quoted, latest, now);
  const extra = parseCatalog(text);
  if (extra !== undefined && !thread.is_group) return 'shared app commands only work in approved groups';
  if (typeof extra === 'string') return extra;
  const work = extra ? { tool: extra.request, summary: extra.summary, handoff: '' } : workRequest(text, now);
  if (typeof work === 'string') return work;
  if (work) {
    const bound =
      thread.is_group && (work.tool.kind === 'catalog' ? extra?.binding : toolBinding(work.tool.kind));
    if (!bound) return work.handoff;
    const id = randomUUID();
    const item: Work = { tool: work.tool, binding: bound, summary: work.summary };
    await c.query(
      `INSERT INTO bot_actions(id,chat_id,requester,sources,state,payload)
      VALUES ($1,$2,$3,$4,'ready',$5)`,
      [id, ...keys, [latest.id], seal(binding(thread.id, id), item)],
    );
    if (work.tool.kind === 'catalog') return 'ready for private review. nothing submitted yet';
    return 'the ' + workLabels[work.tool.kind] + ' is ready for private review. nothing saved to Google yet';
  }
  // A follow-up can amend only the same author's draft via the original
  // bot question. Never infer permission from a bare "yes" or a reaction.
  const previous = quoted?.replyTo
    ? (
        await c.query<Row>(
          `SELECT * FROM bot_actions WHERE chat_id=$1 AND requester=$2 AND state='draft'
     AND sources[cardinality(sources)]=$3 AND created_at>now()-interval '20 minutes' FOR UPDATE`,
          [...keys, quoted.replyTo],
        )
      ).rows[0]
    : undefined;
  if (!previous && !actionCue(text)) return;
  const id = previous?.id ?? randomUUID();
  const key = binding(thread.id, id);
  const sources = [...(previous?.sources ?? []), latest.id];
  if (sources.length > 10) return 'let’s start fresh. what do you want to book or find?';
  const cart = cartFor(text);
  if (!cart && privateDetails(text)) return privacy;
  if (!cart && /https?:\/\/|www\./i.test(text))
    return 'send the name and details in plain text so i can look it up';
  const choice = !previous && !quoted ? chooseTable(text) : undefined;
  let details: Details;
  if (cart && 'request' in cart) {
    details = { input: { id, kind: 'purchase', request: cart.request }, url: cart.url };
  } else {
    if (extract === interpretAction && (!process.env.OPENAI_API_KEY || process.env.NODE_TEST_CONTEXT))
      return 'can’t look that up right now. nothing was booked or bought';
    const prior = previous ? open<Draft>(key, previous.payload) : undefined;
    const identity = tableIdentity(
      id,
      actorKey ?? mac('reservation-actor', latest.senderId),
      thread.id,
      sources[0],
    );
    const metered = prior ? prior.kind === 'restaurant' : likelyTable(text);
    if (metered) {
      const warning = await beginTable(c, identity, !!previous);
      if (warning) return warning;
    }
    let d: Draft;
    try {
      d = await extract({
        text: choice?.request ?? text,
        now,
        prior,
        quoted: quoted?.text,
      });
    } catch {
      return 'couldn’t put that together. can you send the details again without any personal info?';
    }
    if (d.kind === 'ignore') return;
    if (d.kind === 'clarify') return 'what would you like me to help with?';
    if (prior && prior.kind !== d.kind) return 'Please start a new request for that.';
    if (d.kind === 'restaurant') {
      if (!metered) {
        const warning = await beginTable(c, identity, !!previous);
        if (warning) return warning;
      }
      if (choice) {
        if (d.subject && resolveRestaurant(d.subject + ', ' + (d.area ?? 'Vancouver')) !== choice.venue)
          return 'Which restaurant and neighbourhood should I use?';
        d.subject = choice.venue.name;
        d.area = 'Vancouver';
      }
      if (d.count !== null && d.count > 8) return 'I can help with tables for up to eight people.';
      if (!d.area && localArea) d.area = localArea;
      // Replying "book that one" can resolve to a waitlist-only venue
      // even when the latest message never mentions the restaurant.
      if (d.subject && isBigWay(d.subject)) {
        if (previous) await c.query("DELETE FROM bot_actions WHERE id=$1 AND state='draft'", [id]);
        return bigWayAnswer(d.subject + ' ' + (d.area ?? ''));
      }
    }
    let result;
    try {
      result = prepareAction(d, now);
    } catch {
      return 'couldn’t put that together. can you send the details again without any personal info?';
    }
    if ('ask' in result) {
      await c.query(
        `INSERT INTO bot_actions(id,chat_id,requester,sources,state,payload)
        VALUES ($1,$2,$3,$4,'draft',$5)
        ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,sources=excluded.sources,updated_at=now()`,
        [id, ...keys, sources, seal(key, d)],
      );
      return result.ask;
    }
    details = { input: { id, kind: d.kind, request: result.request }, url: result.url };
  }
  const kind = details.input.kind;
  // Once checkout has been handed off in chat, never offer a second
  // checkout in the dashboard, even if a provider is connected later.
  // The operator's merchant credentials and dashboard are for approved
  // groups only. A DM gets a link back to that person and no order record.
  const route = thread.is_group && !cart ? createActionProvider(kind, details.input.request) : undefined;
  const contact = kind === 'restaurant' ? venueHandoff(details.input.request) : undefined;
  if (contact) details.url = contact.url;
  details.manual = !route;
  if (route?.channel) details.channel = route.channel;
  if (kind === 'restaurant' && details.manual) await manualTable(c, id);
  if (!thread.is_group) {
    if (previous) await c.query("DELETE FROM bot_actions WHERE id=$1 AND state='draft'", [id]);
  } else
    await c.query(
      `INSERT INTO bot_actions(id,chat_id,requester,sources,state,payload)
    VALUES ($1,$2,$3,$4,'ready',$5)
    ON CONFLICT(id) DO UPDATE SET state='ready',payload=excluded.payload,sources=excluded.sources,updated_at=now()`,
      [id, ...keys, sources, seal(key, details)],
    );
  if (cart) return 'got the cart link ready. you’ll still need to check out\n' + details.url;
  if (details.channel) {
    const [place, party, slot] = details.input.request.split(' · ');
    const venue = resolveRestaurant(place);
    const name = venue?.name ?? place;
    const [date, time] = slot.split(' at ');
    const day = new Date(date + 'T12:00Z').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
      timeZone: 'UTC',
    });
    const [hour, minute] = time.split(':').map(Number);
    const when =
      day +
      ' at ' +
      (hour % 12 || 12) +
      (minute ? ':' + String(minute).padStart(2, '0') : '') +
      (hour < 12 ? 'am' : 'pm');
    const guests = party === '1 people' ? 'one' : party.replace(' people', '');
    return (
      (choice ? 'I’d pick ' + name + '. ' + choice.why + ' ' : '') +
      'I can request a table for ' +
      guests +
      (choice ? '' : ' at ' + name) +
      ' on ' +
      when +
      '. ' +
      (details.channel === 'venue-email' ? 'The email' : 'The call') +
      ' is ready for private approval. Nothing’s booked yet.' +
      (venue ? '\n' + venue.url : '')
    );
  }
  if (!details.manual)
    return (
      'got the ' + noun[kind] + ' request. it’s in the private dashboard for review. nothing submitted yet'
    );
  if (kind === 'restaurant') {
    if (contact) return contact.text;
    const email =
      thread.is_group && toolBinding('email')
        ? ' Or reply “Draft the reservation email” and I’ll prep it for review.'
        : '';
    return (
      'I can’t book this spot directly. Check availability and finish booking here.' +
      email +
      '\n' +
      details.url
    );
  }
  return (
    (kind === 'purchase'
      ? 'here’s where to look. you’ll need to check out there'
      : 'here’s the search. you’ll need to finish booking there') +
    '\n' +
    details.url
  );
}

export async function actionCards(): Promise<ActionCard[]> {
  if (scope() !== 'bot') return [];
  const { rows } = await db().query<
    Row & { chat: string }
  >(`SELECT a.*, t.name AS chat FROM bot_actions a JOIN threads t ON a.chat_id=t.id
    WHERE t.is_group AND t.bot_approved AND
    ((t.selected AND NOT t.muted AND NOT t.stopped AND state IN ('ready','quoted') AND a.created_at>now()-interval '24 hours') OR
      (state NOT IN ('draft','ready','quoted') AND a.updated_at>now()-interval '7 days'))
    ORDER BY a.updated_at DESC LIMIT 30`);
  return rows.map((r) => {
    const entry = unpack(r);
    if ('tool' in entry) {
      const permitted = r.state === 'ready' && entry.binding === currentBinding(entry);
      return {
        id: r.id,
        chat: r.chat,
        kind: entry.tool.kind,
        state: r.state,
        request: entry.summary,
        url: '',
        canQuote: false,
        ...(permitted && { approval: approval(r) }),
      };
    }
    const { input, url, manual, quote, reference } = entry;
    const route = !manual ? createActionProvider(input.kind, input.request, entry.channel) : undefined;
    const canQuote = !!route && route.channel === entry.channel;
    return {
      id: r.id,
      chat: r.chat,
      kind: input.kind,
      state: r.state,
      request: input.request,
      url,
      canQuote,
      reference,
      ...(entry.channel && {
        channel: entry.channel,
        watching: !!entry.watchAfterMs,
        operatorVerified: entry.operatorVerified,
      }),
      ...(canResolve(r, entry) && { resolution: resolution(r) }),
      ...(quote && {
        quote: {
          ...(quote.provider && { provider: quote.provider }),
          summary: quote.summary,
          terms: quote.terms,
          total: quote.total,
          currency: quote.currency,
          expiresAt: quote.expiresAt,
          test: quote.test,
        },
      }),
      ...(canQuote &&
        r.state === 'quoted' &&
        quote &&
        Date.parse(quote.expiresAt) > Date.now() && { approval: approval(r) }),
    };
  });
}

const cmd = z.strictObject({
  action: z.literal('bot-action'),
  id: z.uuid(),
  op: z.enum(['quote', 'approve', 'dismiss', 'check', 'record-booked', 'record-declined', 'stop-watch']),
  confirmContact: z.enum(['venue-email', 'phone']).optional(),
  watchReply: z.literal(true).optional(),
  resolution: z.string().max(100).optional(),
  approval: z.string().max(100).optional(),
  acceptOpenTable: z.literal(true).optional(),
  recipient: z.email().max(254).optional(),
});
const stale = () => new PublicError('This request changed or expired. Refresh the dashboard.', 409);
type Verification = Pick<Unipile, 'account' | 'chat' | 'messages'>;

async function executeWork(work: ReviewedWork, id: string, browse: typeof browseSite) {
  const { tool } = work;
  if (tool.kind === 'browser') {
    const finding = await browse(tool.task, { approved: true, native: false }).catch(() => undefined);
    return { state: finding ? 'confirmed' : 'failed', text: siteReply(finding) };
  }
  const outcome =
    tool.kind === 'catalog'
      ? await executeCatalog(tool, work.binding, id)
      : await executeTool(tool, id, work.binding);
  if (outcome.status === 'unavailable')
    return { state: 'failed', text: 'I couldn’t start that request. Check the app connection.' };
  if (outcome.status === 'unknown')
    return {
      state: 'unknown',
      text: 'I couldn’t verify that update. Check the connected app before trying again.',
    };
  const text =
    tool.kind === 'email'
      ? 'Draft saved in Gmail. It hasn’t been sent.'
      : tool.kind === 'calendar'
        ? 'Added the event to the connected Google Calendar.'
        : tool.kind === 'catalog'
          ? 'The connected app confirmed the request.'
          : 'Added to the connected Google Tasks list.';
  return { state: 'confirmed', text };
}

// A pending result and a lost receipt share one update. Never repeat either
// on later status checks. A final receipt replaces any update still in flight.
async function queueActionNotice(
  c: PoolClient,
  r: Row,
  text: string,
  interim: boolean,
  needsReview = false,
  confirmed?: ActionRequest,
) {
  const plan = 'action:' + r.id;
  const table = confirmed && tableAppointment(confirmed);
  const appointment = table && { ...table, requester: r.requester, sources: r.sources };
  if (!interim || needsReview) {
    await c.query(
      `UPDATE deliveries SET status='cancelled',reply_body=NULL
       WHERE chat_id=$1 AND plan_id=$2 AND kind='reply' AND (revision=1 OR (revision=3 AND NOT $3)) AND status IN ('pending','sending')`,
      [r.chat_id, plan, needsReview],
    );
  }
  const valid = await c.query(
    'SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=ANY($2::text[]) AND digest IS NOT NULL',
    [r.chat_id, r.sources],
  );
  if (!r.sources.length || valid.rowCount !== r.sources.length) return;
  await c.query(
    `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body)
     VALUES ($1,$2,$3,'reply',now(),$4) ON CONFLICT (chat_id,plan_id,revision,kind)
     DO UPDATE SET reply_body=excluded.reply_body WHERE deliveries.status='pending'`,
    [
      r.chat_id,
      plan,
      needsReview ? 3 : interim ? 1 : 2,
      seal(r.chat_id, { text, quoteId: r.sources.at(-1), appointment }),
    ],
  );
}

// This route is reachable only after the existing invite cookie, origin and
// JSON checks. Nothing parsed from chat has a path to this function.
export async function reviewAction(
  raw: unknown,
  instagram: Verification,
  providerFor = createActionProvider,
  browse = browseSite,
) {
  const { data } = cmd.safeParse(raw);
  if (!data || scope() !== 'bot' || !ready()) throw new PublicError('Unavailable.', 403);
  const claim = await transaction(async (c) => {
    const o = await owner(c, true);
    const r = (
      await c.query<Row>("SELECT * FROM bot_actions WHERE id=$1 AND state<>'draft' FOR UPDATE", [data.id])
    ).rows[0];
    if (!r) throw stale();
    const thread = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1 FOR UPDATE', [r.chat_id]))
      .rows[0];
    if (
      !thread ||
      !thread.is_group ||
      !thread.bot_approved ||
      !o.account_id ||
      (data.op !== 'check' && (!allowed(o, thread) || o.interrupted || +thread.started_at > +r.created_at))
    )
      throw stale();
    const action = unpack(r);
    if (data.op === 'dismiss' && ['ready', 'quoted'].includes(r.state)) {
      await c.query('DELETE FROM bot_actions WHERE id=$1', [data.id]);
      return;
    }
    const verifySource = async () => {
      if (!o.account_id) throw stale();
      const limited = () => new PublicError('Instagram checks are on hold. Nothing was submitted.', 429);
      if (await historyRetryAt(o.account_id)) throw limited();
      const [acct, group, messages] = await Promise.all([
        instagram.account(o.account_id),
        instagram.chat(o.account_id, thread.id),
        instagram.messages(o.account_id, thread.id, new Date(+thread.started_at - 1)),
      ]).catch((error) => {
        if (error instanceof ProviderError && error.status === 429) throw limited();
        throw error;
      });
      if (
        !acct.active ||
        acct.userId !== o.self_id ||
        acct.id !== o.account_id ||
        group.id !== thread.id ||
        !group.group
      )
        throw stale();
      await reconcile(c, o.account_id, thread, messages);
      if ((await c.query(pendingFor('$1') + ' LIMIT 1', [thread.id])).rowCount) return false; // Commit missed opt-outs and edits before rejecting this approval.
      const marks = await c.query<{ message_id: string; digest: string | null }>(
        'SELECT message_id,digest FROM message_marks WHERE chat_id=$1 AND message_id=ANY($2::text[])',
        [thread.id, r.sources],
      );
      for (const source of r.sources) {
        const msg = messages.find((m) => m.id === source && m.chatId === thread.id && !m.self);
        if (!msg || mac('content', msg.text) !== marks.rows.find((m) => m.message_id === source)?.digest)
          throw stale();
        if (
          'tool' in action &&
          action.tool.kind === 'browser' &&
          mac('participant', JSON.stringify([thread.id, msg.senderId])) !== r.requester
        )
          throw stale();
      }

      return true;
    };
    if ('tool' in action) {
      if (
        data.op !== 'approve' ||
        r.state !== 'ready' ||
        !data.approval ||
        !equal(data.approval, approval(r)) ||
        Date.now() - +r.created_at >= cutoff ||
        currentBinding(action) !== action.binding ||
        (action.tool.kind === 'browser' && (data.recipient || data.acceptOpenTable)) ||
        (action.tool.kind === 'calendar' && Date.parse(action.tool.startsAt) <= Date.now())
      )
        throw stale();
      if (action.tool.kind === 'email') {
        if (!data.recipient) throw new PublicError('Enter a recipient privately for this draft.', 400);
        action.tool.to = data.recipient;
      }
      if (!(await verifySource())) return 'wait' as const;
      await c.query("UPDATE bot_actions SET state='submitting',updated_at=clock_timestamp() WHERE id=$1", [
        r.id,
      ]);
      return { r, work: action, account: o.account_id };
    }
    if (action.manual) throw stale();
    if (data.op === 'record-booked' || data.op === 'record-declined' || data.op === 'stop-watch') {
      // An operator can reconcile a real reply without turning an arbitrary
      // Gmail message, model output or Instagram reaction into a receipt.
      if (!canResolve(r, action) || !data.resolution || !equal(data.resolution, resolution(r))) throw stale();
      if (data.op === 'stop-watch') {
        if (action.channel !== 'venue-email' || !action.watchAfterMs) throw stale();
        delete action.watchAfterMs;
        await c.query('UPDATE bot_actions SET status_due_at=NULL, payload=$2 WHERE id=$1', [
          r.id,
          seal(binding(r.chat_id, r.id), action),
        ]);
        return;
      }
      const booked = data.op === 'record-booked';
      const canReport = Date.now() - +r.created_at < cutoff && (await verifySource().catch(() => false));
      action.operatorVerified = true;
      delete action.watchAfterMs;
      await c.query(
        'UPDATE bot_actions SET state=$2,payload=$3,status_due_at=NULL,updated_at=clock_timestamp() WHERE id=$1',
        [r.id, booked ? 'confirmed' : 'failed', seal(binding(r.chat_id, r.id), action)],
      );
      if (canReport)
        await queueActionNotice(
          c,
          r,
          organizerFollowUp(action.input, booked),
          false,
          false,
          booked ? action.input : undefined,
        );
      else
        await c.query(
          "UPDATE deliveries SET status='cancelled',reply_body=NULL WHERE chat_id=$1 AND plan_id=$2 AND status='pending'",
          [r.chat_id, 'action:' + r.id],
        );
      return;
    }
    const api = providerFor(action.input.kind, action.input.request, action.channel);
    if (api && api.channel !== action.channel) throw stale();
    if (!api) throw new PublicError('Connect the booking or shopping provider first.', 409);
    if (data.op === 'check') {
      if (!['unknown', 'pending', 'submitting'].includes(r.state) || !action.quote) throw stale();
      if (
        action.channel === 'venue-email' &&
        (!action.watchAfterMs ||
          !action.reference ||
          Date.now() - +r.created_at >= cutoff ||
          !allowed(o, thread) ||
          o.interrupted ||
          +thread.started_at > +r.created_at)
      )
        throw stale();
      if (r.state === 'submitting' && Date.now() - +r.updated_at < 180_000)
        throw new PublicError('Still submitting. Check again in a few minutes.', 409);
      return { r, action, api, account: o.account_id };
    }
    if (Date.now() - +r.created_at >= cutoff) throw stale();
    if (data.op === 'quote' && r.state === 'ready') {
      await claimTable(c, action.input, 'quote');
      return { r, action, api, account: o.account_id };
    }
    if (
      data.op !== 'approve' ||
      r.state !== 'quoted' ||
      !action.quote ||
      action.channel !== data.confirmContact ||
      (action.channel && action.quote.provider !== action.channel) ||
      (data.watchReply && action.channel !== 'venue-email') ||
      (action.quote.provider === 'opentable' && !data.acceptOpenTable) ||
      !data.approval ||
      !equal(data.approval, approval(r)) ||
      Date.parse(action.quote.expiresAt) <= Date.now()
    )
      throw stale();
    if (!(await verifySource())) return 'wait' as const;
    if (Date.parse(action.quote.expiresAt) <= Date.now()) throw stale();
    await claimTable(c, action.input, 'submit');
    if (data.watchReply) action.watchAfterMs = Date.now();
    // Commit the claim before the network write, even if the process dies.
    await c.query("UPDATE bot_actions SET state='submitting',updated_at=clock_timestamp() WHERE id=$1", [
      r.id,
    ]);
    return { r, action, api, account: o.account_id };
  });
  if (claim === 'wait') throw new PublicError('New messages are syncing. Refresh before approving.', 409);
  if (!claim) return { ok: true };
  if (claim.work) {
    const { r, work, account } = claim;
    const { state, text } = await executeWork(work, r.id, browse);
    await transaction(async (c) => {
      const o = await owner(c, true);
      const changed = await c.query(
        "UPDATE bot_actions SET state=$2, updated_at=clock_timestamp() WHERE id=$1 AND state='submitting'",
        [r.id, state],
      );
      if (!changed.rowCount || !text || account !== o.account_id || o.interrupted) return;
      const thread = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [r.chat_id])).rows[0];
      if (!thread || !allowed(o, thread) || +thread.started_at > +r.created_at) return;
      // A site result is a second reply to the original question. Editing or
      // deleting it can still suppress the link during and after navigation.
      const browser = work.tool.kind === 'browser';
      const source = r.sources[0];
      if (browser) {
        const valid = await c.query(
          'SELECT 1 FROM message_marks WHERE chat_id=$1 AND message_id=$2 AND digest IS NOT NULL',
          [r.chat_id, source],
        );
        if (!valid.rowCount || currentBinding(work) !== work.binding) return;
      }
      await c.query(
        `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at,reply_body)
        VALUES ($1,$2,$3,'reply',now(),$4) ON CONFLICT DO NOTHING`,
        [
          r.chat_id,
          browser ? source : 'action:' + r.id,
          browser ? 2 : 1,
          seal(r.chat_id, { text, quoteId: source }),
        ],
      );
    });
    return { ok: true };
  }
  const { r, action, api, account } = claim;
  if (data.op === 'quote') {
    // Never hold the group worker's organizer lock through a supplier search.
    try {
      action.quote = await api.quote(action.input);
    } catch {
      throw new PublicError('No verified quote available. Nothing was submitted.', 502);
    }
    const saved = await db().query(
      `UPDATE bot_actions SET state='quoted',payload=$2,updated_at=clock_timestamp()
      WHERE id=$1 AND state='ready' AND payload=$3 AND created_at>now()-interval '24 hours'`,
      [r.id, seal(binding(r.chat_id, r.id), action), r.payload],
    );
    if (!saved.rowCount) throw stale();
    return { ok: true };
  }
  let result: ActionResult;
  try {
    result =
      data.op === 'check'
        ? await api.status(action.input, action.quote, action.reference, action.watchAfterMs)
        : await api.commit(action.input, action.quote!);
  } catch {
    result = { status: 'unknown' };
  }
  result = verifiedResult(action.quote, result);
  await transaction(async (c) => {
    const o = await owner(c, true);
    const mail = action.channel === 'venue-email';
    const closed = result.status === 'confirmed' || result.status === 'failed';
    const reference = result.reference ?? action.reference;
    if (closed || !reference) delete action.watchAfterMs;
    const changed = await c.query(
      `UPDATE bot_actions SET state=$2,payload=$3,updated_at=clock_timestamp(),slow_status=$5,
       status_due_at=CASE
         WHEN $2 IN ('confirmed','failed') OR $4 OR status_checks>=5 THEN NULL
         WHEN $2='pending' AND status_checks=0 AND status_due_at IS NULL THEN clock_timestamp()+CASE WHEN $5 THEN interval '5 minutes' ELSE interval '15 seconds' END
         ELSE status_due_at END
       WHERE id=$1 AND state IN ('submitting','pending','unknown') AND ($6::bytea IS NULL OR payload=$6) RETURNING id`,
      [
        r.id,
        result.status,
        seal(binding(r.chat_id, r.id), { ...action, reference }),
        !!action.quote?.test || (mail && !action.watchAfterMs),
        mail,
        action.channel && data.op === 'check' ? r.payload : null,
      ],
    );
    if (!changed.rowCount || o.account_id !== account || o.interrupted) return;
    const text = actionFollowUp(action.input, action.quote, result);
    if (!text) return;
    const thread = (await c.query<Thread>('SELECT * FROM threads WHERE id=$1', [r.chat_id])).rows[0];
    if (!thread?.is_group || !allowed(o, thread) || +thread.started_at > +r.created_at) return;
    await queueActionNotice(
      c,
      r,
      text,
      result.status === 'pending' || result.status === 'unknown',
      !!action.channel && result.status === 'unknown',
      result.status === 'confirmed' ? action.input : undefined,
    );
  });
  return { ok: true };
}
