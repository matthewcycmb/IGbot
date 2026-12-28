// https://callforme.tel/docs/rest-api and https://callforme.tel/docs/mcp
// A quote previews one bounded reservation call. It is never evidence of
// availability. Only the dashboard can authorize the actual POST.
import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../zone';
import type { ActionProvider, ActionResult, bind as bindQuote } from './action-provider';
import { resolveRestaurant } from './reservation-directory';

const service = 'https://callforme.tel';
const demoVenue = {
  name: 'Maple Street Pizza',
  address: 'Fictional demo line',
  phone: '+14697707412',
  byPhone: true,
};
const phone = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const profile = z.strictObject({
  name: z
    .string()
    .trim()
    .max(64)
    .regex(/^[\p{L}][\p{L}\p{M} ’'-]*$/u),
  phone: z.string().regex(phone),
});
const reference = /^call_[\w-]{1,120}$/;
const requestPattern =
  /^([^·\p{Cc}\p{Cf}]{1,180}) · ([1-8]) people · (\d{4}-\d{2}-\d{2}) at ([01]\d:[0-5]\d|2[0-3]:[0-5]\d)$/u;
const questions = [
  'Was the exact table booked without any reservation, cancellation or no-show fees? Yes or no.',
  'Confirmed reservation date (YYYY-MM-DD)',
  'Confirmed reservation time (24-hour HH:MM local)',
  'Confirmed party size (number)',
  'Reservation confirmation number',
];
const constraints =
  'Identify yourself as an AI assistant on a recorded line. No changes, waitlists, payments, holds, cards, deposits, cancellation fees, no-show fees or other charges. Stop if unsure or the restaurant objects.';

function parseRequest(request: string, test: boolean) {
  const match = requestPattern.exec(request);
  if (!match) return;
  const [, place, party, date, time] = match;
  if (place.trim() !== place || !z.iso.date().safeParse(date).success) return;
  if (test && place !== 'Maple Street Pizza, Demo') return;
  const venue = test ? demoVenue : resolveRestaurant(place);
  if (!venue?.byPhone || !phone.test(venue.phone) || (!test && venue.phone === demoVenue.phone)) return;
  const zone = localZone('America/Vancouver', date + 'T12:00:00Z');
  const at = Temporal.ZonedDateTime.from(date + 'T' + time + '[' + zone + ']', {
    disambiguation: 'reject',
  }).epochMilliseconds;
  const spokenDate = Temporal.PlainDate.from(date).toLocaleString('en-US', { dateStyle: 'full' });
  const goal =
    `Book one table for ${party} on ${spokenDate} (${date}) at ${time} Vancouver time, only at ${venue.name}. ` +
    'No other date or time. Ask the host to repeat the full date, time, party size and reservation number.';
  const digest = createHash('sha256')
    .update(JSON.stringify([venue.name, venue.address, venue.phone, goal, constraints, questions]))
    .digest('hex');
  return { venue, party, date, time, goal, at, digest };
}
type Slot = NonNullable<ReturnType<typeof parseRequest>>;

async function read(response: Response) {
  if (
    !response.ok ||
    !response.body ||
    !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
  )
    throw Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let remaining = 256 * 1024;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    remaining -= value.byteLength;
    if (remaining < 0) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

const active = ['queued', 'calling', 'ringing', 'in_progress'];
const empty = z.array(z.unknown()).length(0);
const evidence = z.object({
  demo: z.boolean(),
  to: z.string().max(140),
  goal: z.string(),
  pending_question: z.null(),
  pending_question_id: z.null().optional(),
  pending_questions: empty.optional(),
  unanswered_questions: empty,
  answers: z
    .array(
      z.object({
        question: z.string(),
        answer: z.string(),
        confidence: z.literal('stated'),
        quote: z.string().trim().min(1).max(2000),
      }),
    )
    .length(questions.length),
  outcome: z.object({
    success: z.literal(true),
    type: z.literal('booked'),
    reached_human: z.literal(true),
    reached_voicemail: z.literal(false),
    booked_time: z.string(),
    appointment_time: z.string().nullish(),
    confirmation_number: z.string().regex(/^(?=.*\d)[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/),
    deviations: empty,
    unanswered_questions: empty,
    business_needed: z.null().optional(),
    price_quoted: z.null().optional(),
    auto_redial: z.null().optional(),
    next_steps: z
      .string()
      .regex(/^none\.?$/i)
      .nullish(),
  }),
});
function verifiedNumber(raw: unknown, slot: Slot, test: boolean) {
  const parsed = evidence.safeParse(raw);
  if (!parsed.success) return;
  const { demo, goal, to, outcome, answers } = parsed.data;
  const { venue, party, date, time } = slot;
  // Match the destination even on formatted receipts such as
  // "Maple Street Pizza (469) 770-7412". Do not interpret the summary.
  const number = to.replace(/\D/g, '');
  if (
    demo !== test ||
    goal !== slot.goal ||
    (number !== venue.phone.slice(1) && number !== venue.phone.slice(2))
  )
    return;
  if (
    ![date + ' ' + time, date + 'T' + time, date + ' at ' + time].includes(outcome.booked_time) ||
    (outcome.appointment_time && outcome.appointment_time !== outcome.booked_time)
  )
    return;
  const expected = ['yes', date, time, party, outcome.confirmation_number];
  for (const [i, a] of answers.entries()) {
    if (a.question !== questions[i] || a.answer.trim().toLowerCase() !== expected[i].toLowerCase()) return;
  }
  return outcome.confirmation_number;
}

export function createPhoneTables(bind: typeof bindQuote, request?: string): ActionProvider | undefined {
  const test = process.env.IGBOT_PHONE_DEMO === '1';
  const live = process.env.IGBOT_PHONE_LIVE === '1';
  const secret = process.env.APP_SECRET;
  if (test === live || !secret || secret.length < 32) return;
  const key = test ? undefined : process.env.CALLFORME_KEY;
  if (live && (!key || !/^cfm_[\w-]{1,220}$/.test(key))) return;
  const raw = test ? undefined : process.env.IGBOT_PHONE_DINER;
  let guest: z.infer<typeof profile>;
  try {
    guest = test ? { name: 'Sam', phone: '+16045550123' } : profile.parse(JSON.parse(raw ?? ''));
    if (request !== undefined && (parseRequest(request, test)?.at ?? 0) <= Date.now()) return;
  } catch {
    return;
  }
  const current = () =>
    process.env.APP_SECRET === secret &&
    (process.env.IGBOT_PHONE_DEMO === '1') === test &&
    (process.env.IGBOT_PHONE_LIVE === '1') === live &&
    (test || (process.env.CALLFORME_KEY === key && process.env.IGBOT_PHONE_DINER === raw));
  // Also reject duplicate dispatch on this instance. Across workers the
  // durable approval claim and the vendor Idempotency-Key protect the action.
  const attempted = new Set<string>();

  function endpoint(path: string, auth = true, submission?: { id: string; body: object }) {
    return fetch(service + path, {
      method: submission ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(key && auth && { Authorization: 'Bearer ' + key }),
        ...(submission && { 'Content-Type': 'application/json', 'Idempotency-Key': submission.id }),
      },
      body: submission && JSON.stringify(submission.body),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(9000),
    });
  }
  async function preflight() {
    const pricing = endpoint('/v1/pricing', false).then(read);
    if (test) {
      const data = z
        .object({ demo_lines: z.array(z.object({ name: z.string(), phone: z.string(), cost: z.string() })) })
        .parse(await pricing);
      const [row, ...others] = data.demo_lines.filter((r) => r.phone === demoVenue.phone);
      if (!row || others.length || row.name !== demoVenue.name || row.cost !== 'Free') throw Error();
      return;
    }
    const [rates, account, spec] = await Promise.all([
      pricing,
      endpoint('/v1/account').then(read),
      endpoint('/openapi.json', false).then(read),
    ]);
    z.object({
      perCallCents: z.literal(100),
      includedMinutes: z.literal(2),
      perExtraMinuteCents: z.literal(40),
      maxCallMinutes: z.literal(30),
    }).parse(rates);
    z.object({ balance_cents: z.number().int().min(100), auto_reload: z.literal(false) }).parse(account);
    // The live pricing endpoint describes the ordinary per-minute tariff.
    // Check the separate hard cap still exists on the vendor's write endpoint.
    const schema = z.object({ paths: z.record(z.string(), z.unknown()) }).parse(spec).paths['/v1/calls'];
    const route = z
      .object({ post: z.object({ requestBody: z.object({ content: z.record(z.string(), z.unknown()) }) }) })
      .parse(schema);
    z.object({
      schema: z.object({ properties: z.object({ max_cost_usd: z.object({ type: z.literal('number') }) }) }),
    }).parse(route.post.requestBody.content['application/json']);
  }

  return bind(secret, JSON.stringify(['phone-v2', test, key, guest]), {
    async quote(input) {
      const slot = parseRequest(input.request, test);
      if (!current() || input.kind !== 'restaurant' || !slot || slot.at <= Date.now()) throw Error();
      await preflight();
      const { venue, party, date, time } = slot;
      return {
        id: slot.digest,
        provider: 'phone',
        test,
        summary: `${venue.name} · ${venue.address} · ${venue.phone} · ${party} people · ${date} at ${time} Vancouver time`,
        terms:
          `CallForMe will record and transcribe one AI call for ${guest.name} (${guest.phone}). ` +
          (test
            ? 'Free fictional demo only. '
            : 'Up to USD $1 for the call, even if no table is available. ') +
          'No deposits, booking, cancellation or no-show fees. No changes or waitlist. Availability is unverified.',
        total: test ? '0.00' : '1.00',
        currency: 'USD',
        expiresAt: new Date(Math.min(slot.at, Date.now() + 300000)).toISOString(),
      };
    },
    async commit(input, quote): Promise<ActionResult> {
      const slot = parseRequest(input.request, test);
      const refused: ActionResult = { status: 'failed', test };
      if (
        !current() ||
        input.kind !== 'restaurant' ||
        !slot ||
        slot.digest !== quote.id ||
        slot.at <= Date.now()
      )
        return refused;
      try {
        await preflight();
      } catch {
        return refused;
      }
      if (!current() || Math.min(slot.at, Date.parse(quote.expiresAt)) <= Date.now()) return refused;
      if (attempted.has(input.id)) return { status: 'unknown', test };
      attempted.add(input.id);
      try {
        const response = await endpoint('/v1/calls', true, {
          id: input.id,
          body: {
            phone: slot.venue.phone,
            business_name: slot.venue.name,
            on_behalf_of: guest.name,
            callback_number: guest.phone,
            goal: slot.goal,
            if_asked:
              'Use the name ' +
              guest.name +
              ' for the table. Only if the host needs a callback number for this booking, use ' +
              guest.phone +
              '. For seating, a standard indoor table is fine. Decline all alternate times or terms. If anything else is required, stop without booking.',
            constraints,
            questions,
            max_cost_usd: 1,
          },
        });
        if ([400, 401, 402, 403, 429].includes(response.status)) return refused;
        const start = z
          .object({ call_id: z.string().regex(reference), status: z.enum(['calling', 'queued']) })
          .parse(await read(response));
        return { status: 'pending', reference: start.call_id, test };
      } catch {
        return { status: 'unknown', test };
      }
    },
    async status(input, quote, id): Promise<ActionResult> {
      const slot = parseRequest(input.request, test);
      if (
        !current() ||
        input.kind !== 'restaurant' ||
        !slot ||
        quote?.id !== slot.digest ||
        !id ||
        !reference.test(id)
      )
        return { status: 'unknown', test };
      const uncertain: ActionResult = { status: 'unknown', reference: id, test };
      try {
        const raw = await read(await endpoint('/v1/calls/' + id + '?transcript=none'));
        const call = z
          .object({ call_id: z.literal(id), status: z.string(), analysis_pending: z.boolean().optional() })
          .parse(raw);
        if (active.includes(call.status) || (call.status === 'ended' && call.analysis_pending))
          return { status: 'pending', reference: id, test };
        const code = call.status === 'ended' && verifiedNumber(raw, slot, test);
        return code ? { status: 'confirmed', reference: code, test } : uncertain;
      } catch {
        return uncertain;
      }
    },
  });
}
