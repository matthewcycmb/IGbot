// A cue is a reason to offer a suggestion in an approved group. It never
// authorizes a transaction, reminder, pin or other change.
export type PlanningKind = 'food' | 'activity' | 'time' | 'place';

function casual(text: string) {
  if (text.length > 180 || /[\r\n@/#"“”<>]/.test(text)) return '';
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey+|yo+|ok(?:ay)?|alright|so+|guys|yall|chat|gang|team|everyone)[,! ]+){1,4}/, '')
    .replace(/(?:[?!., ]+(?:tho|lol+|lmao+|pls|please)){0,2}[?!. ]*$/, '');
}

const when =
  / (?:(?:for|on) )?(?:(?:this|next) )?(?:today|later|tonight|tn|tomorrow|tmr+w?|tmw|tmrrow|weekend|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?: (?:morning|afternoon|evening|night))?$/;
// An optional area helps tailor a fallback only. Never copy it into a
// service request here. The restaurant flow verifies search terms separately.
const area = / (?:in|near|around) ([\p{L}-]{2,30}(?: [\p{L}-]{1,30}){0,3})$/u;
function questionParts(text: string) {
  const question = casual(text).replace(/(?<!\bfor|\byou|\bto)[,? ]+(?:guys|chat|yall|everyone)$/, '');
  const first = question.replace(when, '');
  const place = first.match(area);
  const topic = first.replace(area, '').replace(when, '');
  return { question, topic, place: place?.[1] };
}

const meal = / for (?:food|breakfast|brunch|lunch|dinner|supper|dessert|coffee|drinks|a bite)$/;
// Reduce spoken variants to an activity. Only shared decisions qualify.
// A question like “what should I do?” has no group subject.
const groupQuestion =
  /^(what time|when|what|where) (?:(?:do )?(?:we|you guys|yall) (?:wanna|want to)|(?:should|could|shall|can|do) we|(?:are |r )?(?:we|you guys|yall)|(?:does )?everyone (?:wanna|want to)) (.+)$/;
const eating = /^(?:eat(?:ing)?|go eat|going to eat|grab(?:bing)? (?:food|a bite))$/;
const outing = /^(?:go(?:ing)?|meet(?:ing)?(?: up)?|hang(?:ing)? out)$/;
const foodIdeas = [
  /^(?:any|anyone (?:have|got)) (?:good )?(?:restaurant|food|lunch|dinner|brunch) (?:ideas|spots|recs|suggestions|recommendations)$/,
  /^(?:(?:any|anyone got) ideas (?:on |for )?|anyone know )(?:where|what) to eat$/,
  /^what (?:food|restaurants?) should we (?:get|try)$/,
  /^(?:what is|whats) everyone craving$/,
];

// Match the whole question. In particular, "what should we eat? never
// mind" and "where should we go if ..." must not leave a pending nudge.
export function planningQuestion(text: string): PlanningKind | undefined {
  const { question, topic, place } = questionParts(text);
  if (
    place &&
    /\b(?:case|if|but|and|do|dont|buy|order|stop|my|our|there|that|need|cancel|book|hospital|emergency|secret|private|trouble|danger|doubt)\b/.test(
      place,
    )
  )
    return;
  // Also recognize the group naming the impasse in a single message.
  const stuck = topic.match(
    /^(?:we (?:cant decide|dont know)|(?:idk|no idea|i dont know)(?= .+ we )) (.+)$/,
  )?.[1];
  if (stuck) {
    const choice = stuck.replace(/ we (?:should|can|could|wanna|want to) /, ' to ');
    if (/^(?:what|where) to (?:eat|grab food|go for dinner)$/.test(choice)) return 'food';
    if (/^where to (?:meet(?: up)?|go|hang out)$/.test(choice)) return 'place';
    if (/^(?:when|what time) to (?:meet(?: up)?|go|leave)$/.test(choice)) return 'time';
    if (choice === 'what to do') return 'activity';
    return;
  }
  const core = topic.replace(meal, '');
  const [, questionWord, action] = groupQuestion.exec(core) ?? [];
  if (questionWord === 'when' || questionWord === 'what time') {
    if (outing.test(action) || /^(?:leave|leaving|eat|eating|all free)$/.test(action)) return 'time';
    return;
  }
  if (
    /^(?:when|what time) (?:works for (?:everyone|yall|you guys)|is everyone free|is (?:lunch|dinner|brunch))$/.test(
      core,
    )
  )
    return 'time';
  const where =
    (questionWord === 'where' && outing.test(action)) ||
    /^wheres (?:the|our) (?:meeting spot|meetup)$/.test(core);
  const what =
    (questionWord === 'what' && /^do(?:ing)?$/.test(action)) ||
    /^whats (?:the|our) (?:plan|move)$/.test(core);
  const ideas = /^(?:any ideas|anyone got ideas|any plans|any suggestions)$/.test(core);
  if (core !== topic) {
    if (
      where ||
      what ||
      ideas ||
      core === 'whats' ||
      (questionWord === 'what' && /^(?:get|have|having|grab|make|thinking|feeling|order)$/.test(action))
    )
      return 'food';
  }
  if ((questionWord && eating.test(action)) || foodIdeas.some((pattern) => pattern.test(topic)))
    return 'food';
  if (where) return 'place';
  if (what || (topic !== question && ideas)) return 'activity';
}

export function unsureReply(text: string): boolean {
  if (/^\s*🤷[\p{Emoji_Modifier}\u200d♀♂\uFE0F]*\s*$/u.test(text)) return true;
  const reply = casual(text)
    .replace(/^(?:(?:lol+|lmao+|honestly|tbh|uh+|um+|h+m+)[, ]+){1,3}/, '')
    .replace(/(?:[, ]+(?:tbh|honestly|either|yet|wbu|hbu|what about you)){1,2}$/, '');
  return (
    /^(?:idk+(?:[, ]+(?:u|you|yet|man|bro|either))?|i ?dunno+|dunno+|(?:i )?(?:dont|do not) (?:really )?know)$/.test(
      reply,
    ) ||
    /^(?:(?:im |i am )?(?:really )?(?:not sure|unsure|undecided|clueless)|(?:i have )?no (?:idea|clue))$/.test(
      reply,
    ) ||
    /^(?:whatever|anythings?(?: (?:is )?(?:fine|good|works))?|(?:im )?(?:down|good) (?:for|with) (?:anything|whatever))$/.test(
      reply,
    ) ||
    /^(?:up to (?:u|you|yall|you guys)|(?:you|u) (?:pick|decide|choose)|i dont mind|idc)$/.test(reply)
  );
}

export const prompts: Record<PlanningKind, string> = {
  food: 'Which city or neighbourhood should I check for food?',
  activity: 'What about a photo scavenger hunt? Pick five things to find in 20 minutes.',
  time: 'What’s the earliest everyone can make it?',
  place: 'What area works for everyone?',
};

export function nudgeText(kind: PlanningKind, originalQuestion = '') {
  if (kind === 'food') {
    const { place } = questionParts(originalQuestion);
    if (place && !/^(?:me|us|here|there|you|home)$/.test(place)) return 'What’s the budget per person?';
  }
  return prompts[kind];
}
