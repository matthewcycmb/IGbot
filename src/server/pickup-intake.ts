import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { suspicious } from './hugo-safety';
import {
  findPickup,
  pickupEnabled,
  quotePickup,
  quoteSchema,
  selectionSchema,
  submitPickup,
  type PickupQuote,
} from './pickup';

const common = {
  kind: z.literal('pickup'),
  question: z.string().min(1).max(800).optional(),
  delivery: z
    .strictObject({ approval: z.string(), prompt: z.strictObject({ id: z.string(), text: z.string() }) })
    .optional(),
};
const intake = z.discriminatedUnion('step', [
  z.strictObject({ ...common, step: z.literal('details') }),
  z.strictObject({ ...common, step: z.literal('contact'), selection: selectionSchema }),
  z.strictObject({ ...common, step: z.literal('approve'), quote: quoteSchema, actionId: z.string().uuid() }),
]);
export type PickupDraft = z.infer<typeof intake>;
type Answer = { text: string; draft?: PickupDraft; issue?: 'payment' };
const stopped = { text: 'I stopped that pickup request. Nothing ordered.' };
const format = (cents: number) => '$' + (cents / 100).toFixed(2);
const approval = (q: PickupQuote) => 'order ' + format(q.totalCents + q.feeCents);
function review(q: PickupQuote) {
  const s = q.selection;
  return (
    s.quantity +
    ' × ' +
    s.dish +
    ' for pickup ASAP at ' +
    s.name +
    ', ' +
    s.address +
    '.\n' +
    format(q.subtotalCents) +
    ' food + ' +
    format(q.taxCents) +
    ' tax + ' +
    format(q.serviceFeeCents) +
    ' service + $0 tip + ' +
    format(q.feeCents) +
    ' MealMe fee.\n' +
    'Pay ' +
    format(q.totalCents + q.feeCents) +
    ' USD from the workspace wallet? Reply “' +
    approval(q) +
    '” or cancel.'
  );
}
export function validPickup(d: PickupDraft): boolean {
  return (
    pickupEnabled() &&
    intake.safeParse(d).success &&
    (d.delivery
      ? d.step === 'approve' &&
        !d.question &&
        !!d.delivery.approval &&
        !!d.delivery.prompt.id &&
        d.delivery.prompt.text === review(d.quote)
      : !!d.question && (d.step !== 'approve' || d.question === review(d.quote))) &&
    (d.step !== 'approve' || Date.parse(d.quote.expiresAt) > Date.now())
  );
}
const prefix =
  /^(?:(?:hey|yo|hi)[, ]+)?(?:@?hugo(?:thedog\.co)?[,! ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:(?:please|pls) )?(?:order|get|grab|place (?:a |an )?(?:takeout |pickup )?order)\b *(?:(?:me|us) )?/i;
const unsupported =
  /\b(?:https?|www|test|demo|pretend|if|unless|or|maybe|not|never|instead|don['’]?t|cancel|stop|nvm|remind\w*|call|deposit|card|credit|cash|password|code|email|phone|number|name is|delivery|deliver|tomorrow|later|allerg\w*)\b|@|\d(?:[ ().-]*\d){7}/iu;
function eligible(actor: string) {
  return pickupEnabled() && actor === process.env.HUGO_MEALME_OPERATOR_ACTOR;
}
export function pickupRequest(text: string, actor: string): boolean {
  return (
    eligible(actor) &&
    text.length <= 240 &&
    prefix.test(text.trim()) &&
    /\b(?:take[ -]?out|pick[ -]?up)\b/i.test(text) &&
    !unsupported.test(text) &&
    !suspicious(text)
  );
}
function parseDetails(text: string) {
  const details = text
    .trim()
    .replace(prefix, '')
    .replace(/\b(?:for )?(?:take[ -]?out|pick[ -]?up)\b/gi, ' ')
    .replace(/[.!?]+$/, '')
    .replace(/[, ]+/g, ' ')
    .trim();
  const m =
    /^(?:(\d{1,2}|a|an|one|two|three|four|five)(?:x)? )?(.+?) (?:from|at) (.+?) (?:in )?(\d{5})$/i.exec(
      details,
    );
  if (!m) return;
  const qty = (m[1] ?? '1').toLowerCase();
  const quantity = ['a', 'an'].includes(qty)
    ? 1
    : Number(qty) || ['', 'one', 'two', 'three', 'four', 'five'].indexOf(qty);
  if (quantity < 1 || quantity > 5) return;
  return { quantity, item: m[2], restaurant: m[3], zip: m[4] };
}
function parseContact(text: string) {
  const m = /^([\p{L}’' -]{3,80})[, ]+(\+?[\d ().-]{10,20})$/u.exec(text.trim());
  if (m) return { name: m[1].trim(), phone: m[2] };
}
function ask(draft: PickupDraft): Answer {
  return validPickup(draft) && draft.question ? { draft, text: draft.question } : stopped;
}

export async function pickupIntake(
  text: string,
  actor: string,
  contact: { name?: string; phone?: string },
  previous?: PickupDraft,
): Promise<Answer | undefined> {
  if (!previous && !pickupRequest(text, actor)) return;
  if (
    !eligible(actor) ||
    (previous && (!validPickup(previous) || previous.delivery)) ||
    text.length > 240 ||
    suspicious(text) ||
    /^(?:cancel|stop|no|nope|nah|nvm|never ?mind)[.! ]*$/i.test(text.trim())
  )
    return stopped;
  if (previous?.step === 'approve') {
    const { quote, actionId } = previous;
    if (text.trim().toLowerCase() !== approval(quote))
      return /^(?:yes|yeah|yep|yea|ok|sure)[.! ]*$/i.test(text.trim()) ? ask(previous) : stopped;
    return {
      text: 'I couldn’t verify that order. Check MealMe before ordering again.',
      draft: {
        kind: 'pickup',
        step: 'approve',
        quote,
        actionId,
        delivery: { approval: '', prompt: { id: '', text: '' } },
      },
    };
  }
  let selection;
  if (previous?.step === 'contact') {
    selection = previous.selection;
    contact = parseContact(text) ?? {};
  } else {
    if (unsupported.test(text)) return stopped;
    const details = parseDetails(text);
    if (!details)
      return ask({
        kind: 'pickup',
        step: 'details',
        question:
          'What item, quantity, restaurant and US ZIP? Try “2 cheese pizzas from River Pizza in 98101”.',
      });
    selection = await findPickup(details);
    if (!selection)
      return {
        text: 'I couldn’t verify that exact pickup item and location. Nothing ordered. Can you send their menu link?',
      };
  }
  if (!contact.name || !contact.phone)
    return ask({
      kind: 'pickup',
      step: 'contact',
      selection,
      question:
        selection.quantity +
        ' × ' +
        selection.dish +
        ' at ' +
        selection.name +
        ', ' +
        selection.address +
        '. What first and last name and US phone number should I send to MealMe for the pickup quote?',
    });
  const quote = await quotePickup(selection, { name: contact.name, phone: contact.phone }, actor);
  if (!quote) return { text: 'I couldn’t get a verified pickup total. Nothing ordered.' };
  return ask({ kind: 'pickup', step: 'approve', quote, actionId: randomUUID(), question: review(quote) });
}

export async function finishPickup(
  d: PickupDraft,
  actor: string,
  claim: (actionId: string, source: string) => Promise<boolean>,
  current: () => Promise<boolean>,
): Promise<string> {
  if (!eligible(actor) || !validPickup(d) || d.step !== 'approve' || !d.delivery) return stopped.text;
  const { quote, actionId } = d;
  const result = await submitPickup(
    quote,
    actionId,
    () => claim(actionId, 'mealme:' + quote.quoteId),
    async () => eligible(actor) && (await current()),
  );
  if (result.status === 'verified')
    return 'Confirmed for pickup at ' + quote.selection.name + '! Order #' + result.reference + '.';
  if (result.status === 'uncertain')
    return 'I couldn’t verify that order. It may have gone through. Check MealMe before ordering again.';
  return 'I couldn’t verify this quote or approval. Check MealMe before ordering again.';
}
