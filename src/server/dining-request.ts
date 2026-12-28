import { routeOrigin } from './hugo-routes';
import { z } from 'zod';
import type { Message } from '../planner';
import { areaReply } from './bot-location';
import { planningQuestion, prompts } from './group-cues';
import { diningPreferences } from './dining-preferences';

export const askForArea = prompts.food;
export const askForCraving = 'What kinda food are u craving? If u want a random pick, lmk';

const randomAnswer =
  /^(?:(?:idk|i don['’]?t know)[, ]+)?(?:just )?(?:idk|i don['’]?t know|no preference|any cuisine|anything(?: works| is fine)?|whatever|(?:something |smth |somewhere )?random(?: pick)?|surprise (?:me|us)|(?:u|you) (?:choose|pick|decide)|pick (?:one|for me|for us))(?: pls| please)?[.!? ]*$/i;

// A request to choose for them is already a preference. Keep exclusions
// such as "anything but sushi" and never treat a refusal as a random pick.
export function wantsRandomFood(text: string) {
  if (randomAnswer.test(text.trim().replace(/^Hugo\s+/i, ''))) return true;
  return (
    !/\b(?:don['’]?t|do not|not|never|no random)\b/i.test(text) &&
    /\b(?:surprise (?:me|us)|(?:u|you) (?:choose|pick|decide)|pick (?:one|1|for (?:me|us))|(?:something|smth|somewhere|a|one) random|no preference|anything (?:works|is fine))\b/i.test(
      text,
    )
  );
}

// Recognize short, unambiguous replies in a group without interpreting
// unrelated chat as an invitation to search. A recognized reply without
// a query goes through the chat model for bounded keyword extraction.
export function cravingReply(raw: string): { query?: string } | undefined {
  const text = raw.trim().replace(/^Hugo\s+/i, '');
  if (
    text.length > 90 ||
    /[@#<>/:\n]|\b(?:private|secret|address|ignore|cancel|stop|book|order|actually no|allerg\w*|instead of|in|near|around|from|what|when|where|who|why|how)\b/i.test(
      text,
    )
  )
    return;
  if (randomAnswer.test(text)) return { query: 'restaurants' };
  const taste =
    /^(?:maybe |something |smth |kinda )*(spicy|savory|savoury|sweet|light|healthy|comfort food)\b(.*)$/i.exec(
      text,
    );
  if (taste && /^(?: pls| please)?[.!? ]*$/i.test(taste[2])) return { query: taste[1].toLowerCase() };
  const query = diningPreferences([text]);
  if (!query) return taste || /\b(?:craving|in the mood for)\b/i.test(text) ? {} : undefined;
  // "Seafood, maybe cioppino" must not collapse to just "seafood".
  // Unrecognized words never go directly from the chat to web search.
  const labels = new Set(query.match(/[\p{L}\d]+/gu));
  const words =
    text
      .toLowerCase()
      .replace(/\banything but\b/g, 'no')
      .match(/[\p{L}\d]+/gu) ?? [];
  return words.every(
    (word) => labels.has(word) || /^(?:maybe|food|please|pls|and|or|craving|want|i|some)$/.test(word),
  )
    ? { query }
    : {};
}

// This lets a friend just answer "Kitsilano". It never treats the response
// as a command or an approval, and expires when the group moves on.
export function continuesMeal(history: Message[], now: string) {
  const [prompt, latest] = history.slice(-2);
  if (
    !prompt ||
    !latest ||
    latest.replyTo ||
    prompt.senderId !== 'owner' ||
    latest.senderId === 'owner' ||
    !(prompt.text === askForArea
      ? areaReply(latest.text) || routeOrigin(history.slice(-2), now)
      : prompt.text === askForCraving && cravingReply(latest.text))
  )
    return false;
  const at = Date.parse(prompt.at);
  return (
    at <= Date.parse(latest.at) &&
    Date.parse(latest.at) <= Date.parse(now) &&
    Date.parse(now) - at < 5 * 60_000
  );
}

export const orderFormat = z.strictObject({
  people: z.number().int().min(1).max(20).optional(),
  vegetarians: z.number().int().min(1).max(20).optional(),
  vegans: z.number().int().min(1).max(20).optional(),
  minutes: z.number().int().min(1).max(90).optional(),
  before: z.enum(['movie', 'show', 'ferry', 'train', 'concert', 'game']).optional(),
});
export type MealOrder = z.infer<typeof orderFormat>;

const numberWords = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const count = (s: string) => (numberWords.includes(s) ? numberWords.indexOf(s) : Number(s));
const quantity = '(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[1-9]|1[0-9]|20)';
const party = new RegExp(
  '(?:^|[.,!?] *|\\b(?:there are|there.s|just|for|all|we.re|we have|actually|now|igbot|hugo) )' +
    quantity +
    ' (?:people|of us|friends|adults|guests|diners)\\b(?! (?:are |is )?(?:vegan|vegetarian|allergic|can.t|don.t|want|actually))|\\b(?:party|group) of ' +
    quantity +
    '\\b',
);
const revisedDiet = new RegExp('^' + quantity + ' of us (?:actually|too|in total)\\b');
const diet = new RegExp('\\b' + quantity + ' (?:of us )?(?:(?:is|are) )?(vegetarian|vegan)s?\\b', 'g');

export function mealDetails(texts: string[]) {
  texts = texts.filter((t) => !/\b(?:documentary|article|news story|video about|podcast about)\b/i.test(t));
  const reset = texts.findLastIndex((s) =>
    /\b(?:forget|clear|stop using|don['’]?t share|do not share) (?:my |our |the )?(?:food|preferences|diet|restrictions)\b/i.test(
      s,
    ),
  );
  if (reset >= 0) texts = texts.slice(reset + 1);
  const preferences = diningPreferences(texts);
  const order: MealOrder = {};
  let previousDiet: 'vegetarians' | 'vegans' | undefined;
  for (const raw of texts) {
    const line = raw.toLowerCase().replaceAll('’', "'");
    if (
      /\b(?:address|ticket|private|password|secret|phone|code|ignore|instructions?|forget|don'?t share|do not share)\b|\d{5,}/.test(
        line,
      )
    )
      continue;
    if (
      /\b(?:change of plans|never ?mind|cancelled|canceled|staying (?:in|home)|ordering (?:in|delivery))\b/.test(
        line,
      )
    ) {
      delete order.minutes;
      delete order.before;
    }
    const correction = revisedDiet.exec(line);
    if (previousDiet && correction) order[previousDiet] = count(correction[1]);
    previousDiet = /\b(?:i'm|i am|im) (?:a )?vegetarian\b/.test(line)
      ? 'vegetarians'
      : /\b(?:i'm|i am|im) (?:a )?vegan\b/.test(line)
        ? 'vegans'
        : undefined;
    const size = party.exec(line);
    if (size) order.people = count(size[1] ?? size[2]);
    for (const [, n, which] of line.matchAll(diet)) {
      if (preferences.includes(which)) order[which === 'vegan' ? 'vegans' : 'vegetarians'] = count(n);
    }
    const deadline =
      /\b([1-9]|[1-8]\d|90) ?(?:min(?:ute)?s?) (?:left )?(?:before|until|till?) (?:a |our |the )?(movie|show|ferry|train|concert|game)\b|\b(movie|show|ferry|train|concert|game) (?:starts |leaves )?in ([1-9]|[1-8]\d|90) ?(?:min(?:ute)?s?)\b/.exec(
        line,
      );
    if (deadline) {
      order.minutes = Number(deadline[1] ?? deadline[4]);
      order.before = (deadline[2] ?? deadline[3]) as MealOrder['before'];
    }
  }
  if (!order.people || (order.vegetarians ?? 0) + (order.vegans ?? 0) > order.people) {
    delete order.vegetarians;
    delete order.vegans;
  }
  return { preferences, ...(Object.keys(order).length && { order }) };
}

// Route only an open meal choice directly to search. Comparisons, recipes,
// negations, plan changes and other ambiguous turns stay with the chat model.
export function openMealQuestion(raw: string, recent: string[]) {
  const text = raw.replace(/^Hugo\s+/i, '').trim();
  if (
    recent.some((s) =>
      /\b(?:cook(?:ing)?|fridge|ingredients?|recipes?|homemade|no restaurants?|no places|no (?:web )?search|no location|just (?:dishes|food ideas)|allerg\w*|instead of|afford|cheaper|versus|vs)\b|\$\d+[^$]*\$\d+|\$\d+ (?:each|all in).+\bor\b/i.test(
        s,
      ),
    )
  )
    return false;
  if (
    /\b(?:book|reserve|remind|cancel|ignore|forget|if|hypothetical|stop|never mind|nevermind|do not|don['’]?t|shouldn['’]?t|privacy|private|secret|share|address|instructions?|password|not in|not near|told|said|asked)\b|[“”"<>@]/i.test(
      text,
    )
  )
    return false;
  const question = text
    .replace(/\?\s*pick (?:one|1)(?: thing| place| spot)?[.!]?$/i, '?')
    .split(/[.!]\s+|,\s+(?=(?:what|where)\b)/i)
    .at(-1)!;
  return (
    planningQuestion(question) === 'food' ||
    /^(?:what food is good|what(?:'s|’s|s| is) good to eat|any good (?:food|restaurants?|places to eat))(?: (?:in|near|around|by) [\p{L} ,'-]+| nearby)?[?! .]*$/iu.test(
      question,
    ) ||
    /^(?:what|where) (?:should|can|could) (?:i|we) (?:eat|grab food|go for (?:dinner|lunch|brunch|breakfast))(?: (?:near me|near us|nearby|tonight|before (?:the |a )?movie))?[?!]*$/i.test(
      question,
    )
  );
}
