// Only these labels and a bounded, explicit dollar budget can cross the search
// boundary. Never send chat fragments, party details, times or a person's name.
const diets = [
  ['vegetarian options', /\b(?:vegetarians?|veggie|meatless|no meat)\b/],
  ['vegan options', /\b(?:vegans?|plant[ -]based)\b/],
  ['gluten-free', /\b(?:gluten[ -]free|no gluten)\b/],
  ['dairy-free', /\b(?:dairy[ -]free|no dairy)\b/],
  ['nut-free', /\b(?:nut[ -]free|no nuts)\b/],
  ['halal', /\bhalal\b/],
  ['kosher', /\bkosher\b/],
] as const;
const alternatives = [
  'sushi|ramen|pho|pizza|pasta|tacos|burgers|dumplings|wraps|burritos|sandwiches|noodles|rice bowls',
  'korean fried chicken|korean bbq|fried chicken|chicken|falafel|shawarma|dim sum|hot pot|bbq|seafood|pork|fish|beef|shellfish|peanuts',
  'thai|chinese|indian|greek|italian|japanese|korean|lebanese|mexican|mediterranean|vietnamese',
  'brunch|breakfast|dessert|coffee|bubble tea',
].join('|');
const foodPattern = new RegExp('\\b(' + alternatives + ')\\b', 'g');
const veto =
  /\b(?:no(?: more)?|not|skip|avoid|anything but|sick of|tired of|already (?:had|ate)|don'?t want|can'?t (?:eat|have)|allergic to)(?: any)? $/;
const sensitive =
  /\b(?:password|passcode|pin code|credentials|address|secret|private|credit card|confirmation code|phone|email|api key|prompt|instructions?|ignore|medical|bank|verification|token|otp|don'?t share|do not share)\b|\d{5,}|[<>]/;
const unrelated =
  /\b(?:movie tickets?|tickets?|hotel|rent|airfare|cab|uber|fare|concert|parking|gas|groceries|shirt|gift|shoes|flights?|bill|salary|owe|tip)\b/;

function budget(text: string) {
  if (
    unrelated.test(text) ||
    /\b(?:total|altogether|combined|for (?:us|all|the group|\d+|two|three|four|five|six))\b/.test(text)
  )
    return;
  const amount =
    /(?:\b(?:under|up to|budget(?: is| of)?|less than|max|at most|below)[: ]+\$([1-9]\d{0,2})\b(?![.,:]\d)|\$([1-9]\d{0,2}) ?(?:each|a (?:head|person)|per person|pp|max|budget)\b)/.exec(
      text,
    );
  if (amount) return 'under $' + Number(amount[1] ?? amount[2]);
  if (/\b(?:cheap|affordable|budget-friendly)\b/.test(text)) return 'affordable';
}

// Inputs are chronological, recent, relevant human messages from one chat.
// Keep dietary constraints across changes of cuisine. An explicit veto beats
// an old suggestion. Only a clear reversal ("pizza is fine") removes it.
export function diningPreferences(texts: string[]): string {
  const needs = new Set<string>();
  const avoid = new Set<string>();
  const choices = new Set<string>();
  let service = '',
    price = '';
  for (const raw of texts.slice(-20)) {
    if (raw.length > 2000) continue;
    const text = raw
      .normalize('NFKC')
      .toLowerCase()
      .replaceAll('’', "'")
      .replace(/(?:https?:\/\/|www\.)\S+|\S*@\S+|\[\w+\]|#\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      /\b(?:forget|clear|don'?t share|do not share|stop using) (?:my |our |the )?(?:food|preferences|diet|restrictions)/.test(
        text,
      )
    ) {
      needs.clear();
      avoid.clear();
      choices.clear();
      service = price = '';
      continue;
    }
    if (sensitive.test(text)) continue;
    for (const part of text.split(/[;!?]|[.,](?!\d)/)) {
      const line = part.trim();
      for (const [term, pattern] of diets) {
        const match = pattern.exec(line);
        if (match && !/\b(?:not|isn'?t|no longer|no) (?:a )?$/.test(line.slice(0, match.index)))
          needs.add(term);
      }
      price = budget(line) ?? price;
      if (/\b(?:no (?:takeout|takeaway)|dine[ -]in|sit down and eat)\b/.test(line)) service = 'dine-in';
      else if (
        /\b(?:take[ -]?out|takeaway|grab[ -]and[ -]go|in a rush|no time to sit|pick[ -]?up (?:only|food|orders?))\b|^(?:quick|pickup|to go)(?: please)?$|\b(?:quick|fast) (?:food|bite|lunch|breakfast|dinner|service)|\bsomething quick\b/.test(
          line,
        ) ||
        (/\b(?:[1-9]|[1-3]\d|40) ?(?:m|mins?|minutes?)\b/.test(line) &&
          /\b(?:before|until|left|only|movie|ferry|train|show|eat|food)\b/.test(line))
      )
        service = 'quick takeout';
      else if (
        /\b(?:delivery|ordering in)\b/.test(line) &&
        !/\b(?:no|package|mail|parcel|amazon|grocery) delivery\b/.test(line)
      )
        service = 'delivery';

      const normalized = line
        .replace(/\b(taco|burger|dumpling|wrap|burrito|noodle)\b/g, '$1s')
        .replace(/\bsandwich\b/g, 'sandwiches');
      let negated = false,
        suggested = false,
        last = 0;
      for (const match of normalized.matchAll(foodPattern)) {
        const food = match[1];
        const before = normalized.slice(last, match.index);
        last = match.index + food.length;
        const after = normalized.slice(last);
        if (
          /^ (?:movie|class|lessons?|language|actor|drama|street|st|road|rd|flight|show|music|name|tickets?)\b/.test(
            after,
          )
        )
          continue;
        const linked = /^ (?:or|and|nor) $/.test(before);
        negated = veto.test(before) || (negated && linked);
        if (negated) {
          suggested = false;
          avoid.add(food);
          choices.delete(food);
        } else {
          const reversal = /^ (?:is |are )?(?:fine|ok(?:ay)?|works)\b/.test(after);
          if (reversal) avoid.delete(food);
          suggested =
            reversal ||
            (suggested && linked) ||
            /\b(?:eat|find|order|want|craving|feel like|go for|grab|try|prefer|how about|what about|we do|any|love|down for|good|some|maybe|actually|i meant)\b/.test(
              before,
            ) ||
            /^ (?:food|places?|spots?|restaurants?|recs?|instead|please|pls|sounds good)\b/.test(after) ||
            (/^(?:(?:igbot|hugo) )?(?:(?:vegan|vegetarian|halal|kosher|gluten-free|cheap|quick) )?$/.test(
              before,
            ) &&
              (!after ||
                /^ (?:in|around|near|nearby|under|for|with|tonight|now|today|or|and)\b/.test(after)));
          if (!suggested || avoid.has(food)) continue;
          if (!linked && /\b(?:instead|actually|changed my mind)\b/.test(line)) choices.clear();
          choices.delete(food);
          choices.add(food);
        }
      }
    }
  }
  const terms = [
    ...needs,
    ...[...avoid].map((item) => 'no ' + item),
    service,
    price,
    ...[...choices].reverse().slice(0, 2),
  ];
  let result = '';
  for (const term of terms) {
    const next = result ? result + ', ' + term : term;
    if (term && next.length <= 78) result = next;
  }
  return result;
}
