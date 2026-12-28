import { changeCue, hasActivity, isDateCue, timingFragment } from './proposal';

type Mode = 'invitation' | 'change' | 'answer';
type Place = { location: string; rest: string };

// A restaurant being discussed is not necessarily a meeting place. Strip only
// complete planning phrases and never copy a free-form sentence into the DM.
const tentative =
  /\b(?:or|either|maybe|perhaps|might|probably|if|unless|instead of|around|near(?:by)?|somewhere|anywhere|not|never|no|nah|nope|don['’]?t|can['’]?t|couldn['’]?t|won['’]?t|cancel\w*|avoid|unsure|tbd)\b/i;
const unrelated =
  /\b(?:(?:i|we) (?:just |already )?(?:am|had|ate|have (?!to))|work(?:ing|ed)?|shift|driving|parking|parked|traffic|stop|bus|train|uber|pickup|pick up|drop off|order\w*|deliver\w*|open\w*|clos(?:e|es|ed|ing)|menu|price\w*|reserved?|reservation\w*|bought|buy|get to|directions?|passed|went|was|were|yesterday|heard|saw|love|hate|prefer|think|thought|where(?!:)|why|ignore|instructions?|prompt|assistant|bot|delete|send|reply|tell|call|text|confirm|remind\w*)\b/i;
const preamble = /^(?:(?:hey|ok(?:ay)?|yeah|yep|yes|sure|actually|wait|sorry|please)[, ]+)+/i;
const together = /^(?:can we|could we|shall we|let['’]?s|we should|we could|wanna|want to) /i;
const meetingCue =
  /^(?:meet(?: up| me| us)?|(?:i['’]?ll |we['’]?ll )?(?:meet|see) (?:you|u)|go|do|try|make it|how about|what about)$/i;
const move =
  /^(?:change|move|switch|reschedule)(?: (?:it|that|this|(?:the |our )?(?:place|location|spot|venue|restaurant|plan)))? (?:to|for) /i;
const offer =
  /^(?:how about we (?:do|try)|what if we (?:do|try)|how about|what about|meet(?: up)? (?:at|in|inside)|go to|(?:location|venue|place|where|spot)(?: is|:)) /i;
const accept = / (?:works(?: for me)?|sounds good|it is|instead)$/i;
const dateOrTime =
  /(?:^|[, ]+)(?:(?:on|at|@|for) )?(?:(?:this|next) )?(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|today|tonight|tomorrow|tmr\w*|tmw|noon|midnight|jan\w* \d+|feb\w* \d+|mar\w* \d+|apr\w* \d+|may \d+|jun\w* \d+|jul\w* \d+|aug\w* \d+|sep\w* \d+|oct\w* \d+|nov\w* \d+|dec\w* \d+|\d{1,2}(?::\d\d| ?[ap]\.?m?\.?)(?: ?[ap]\.?m\.?)?|\d{1,2}(?=$| instead$))\b/i;
const street =
  /^\d{1,6} (?:[\p{L}0-9.'’-]+ ){0,5}(?:avenue|ave|street|st|road|rd|blvd|boulevard|lane|ln|dr|drive|way|pl|place|hwy|highway|broadway)\.?$/iu;
const venueType =
  /\b(?:café|cafe|coffee|club|restaurant|bar|grill|diner|bakery|pub|bistro|pizzeria|kitchen|mall|plaza|market|store|shop|shopping cent(?:er|re)|cent(?:er|re)|park|beach|library|garden[s]?|food court|station|stadium|arena|cinema|theat(?:er|re)|museum|hotel|square|building|campus|hall|pier|tavern|court|village|downtown|entrance|outlet|brewery|pizza|sushi|ramen|burger[s]?|ice cream|tea|gym|bridge|street|ave|road|blvd)\b/iu;
// A few common one-word places can be recognized in a lowercase, unmarked
// answer. Other names need an explicit "at", proper casing or a venue type.
const familiar =
  /^(?:starbucks|metrotown|earls|mcdonald['’]?s|wendy['’]?s|jollibee|ikea|breka|chipotle|nando['’]?s|moxie['’]?s|tim hortons|tims|jj bean|the keg|din tai fung|a&w|7-eleven|costco|walmart|target|uniqlo|safeway|mcds|kfc|subway|timmy['’]?s|joey|jinya|whole foods|lougheed|brentwood|oakridge|richmond cent(?:er|re))$/i;
const activityWords =
  /\b(?:grab(?:bing)?|get(?:ting)?|play(?:ing)?|sit(?:ting)?|eat(?:ing)?|hang(?:ing)?|watch(?:ing)?|walk(?:ing)?|outside|games?|leav(?:e|ing)|left|arriv(?:e|ing|ed)|head(?:ed|ing)|com(?:e|ing)|on the way)\b/i;
const conversation =
  /\b(?:and then|but|so|that|this|there|here|else|it|any|which|when|how|what|who|us|me|you|i|u|he|she|they|we|my|our|your|their|his|her|home|usual|same|place|spot|location|venue|address|some|good|great|okay|ok|yes|yea\w*|yup|yep|nope|thanks?|fine|nice|sounds?|sure|bet|awesome|cool|lol|wonderful|perfect|please|sorry|welcome|indeed|hi|hey|haha\w*|idk|something|later|now|early|late|am|pm|ish|morning|afternoon|evening|night|then|least|most|minute|last|business|fun|news|whatever|stuff|later|shopping|sometime|hungry|next|week\w*|soon|available|free|best|probably|actually|already|time|plans?|meet|meeting|agreed|reschedule|move|cancel|change|switch|do|try|at|to|for|go|have|had|get|want|need|would|could|should|let['’]?s|is|are|can|does|did|works?|will)\b/i;

function plausible(name: string, explicit: boolean) {
  if (!name || name.length > 64 || name.split(' ').length > 8) return false;
  if (street.test(name) || familiar.test(name) || /^the food court$/i.test(name)) return true;
  // "Earls and The Keg" lists two stops. Keep names such as "Salt and Straw".
  const stops = name.split(/ (?:and|&) /i);
  if (stops.length > 1 && stops.some((stop) => familiar.test(stop))) return false;
  if (
    !/^[\p{L}][\p{L}\p{M} .&'’-]*[\p{L}\p{M}]$/u.test(name) ||
    /\p{L}\.\p{L}{2}|[.]{2}|^(?:a|an|some) /iu.test(name)
  )
    return false;
  if (
    conversation.test(name) ||
    activityWords.test(name) ||
    /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i.test(
      name,
    ) ||
    /^(?:any|another|different|new|other|some|one) /i.test(name)
  )
    return false;
  const key = name.replace(/^the /i, '');
  // "At lunch", "a restaurant" and "a mall" are not named destinations.
  if (
    /^(?:restaurant|cafe|café|bar|club|store|shop|park|mall|food court|place|building|market|hotel|library|cinema|theat(?:er|re)|station|school|office|downtown|ice cream)$/i.test(
      key,
    )
  )
    return false;
  if (venueType.test(name) && (!hasActivity(key) || key.includes(' '))) return true;
  if (hasActivity(key)) return false;
  const tokens = key.split(' ');
  if (tokens.every((word) => /^(?:\p{Lu}[\p{L}.'’&-]*|&|of|on|and|de)$/u.test(word)) && tokens.length >= 2)
    return true;
  return explicit && tokens.length <= 3 && tokens.every((word) => word.length >= 2) && key.length >= 3;
}

function splitPlace(value: string) {
  const boundary = value.search(dateOrTime);
  return boundary < 0
    ? { name: value, tail: '' }
    : { name: value.slice(0, boundary), tail: value.slice(boundary).replace(/^[, ]+/, '') };
}

// Preserve the original timing for the strict local date parser. A missing
// rest means the sender chose only a place. Never infer a new date from it.
export function readPlace(raw: string, mode: Mode): Place | undefined {
  if (raw.length > 240) return;
  // Exclude a leading addressee before parsing a complete invitation.
  if (mode === 'invitation') raw = raw.replace(/^(?:[\p{L}'’-]+ )?@[\w.]+, +/u, '');
  if (/[\p{Cc}\p{Cf}<>/\\#]|https?:|@\p{L}/iu.test(raw)) return;
  const source = raw
    .trim()
    .replace(/ +/g, ' ')
    .replace(/(?:\p{Extended_Pictographic}\uFE0F? *)+$/u, '')
    .trim();
  const text = source
    .replace(/[?!.]+$/, '')
    .replace(preamble, '')
    .trim();
  // "Can we have dinner at Earls?" is an invitation. Keep the guard
  // against statements such as "we have dinner at Earls" in other contexts.
  const topic = mode === 'invitation' ? text.replace(/^(?:can|could|shall) we (?=have )/i, '') : text;
  if (!text || tentative.test(text) || unrelated.test(topic) || /[?!]/.test(text)) return;
  const ending = source.endsWith('?') ? '?' : '';
  const body = text.replace(accept, '');
  const base = body.replace(together, '');
  const stripped = base.replace(move, '').replace(offer, '');
  const direct = base !== body ? stripped.replace(/^(?:do|try|make it) /i, '') : stripped;
  const signaled = direct !== base || body !== text;
  const finish = (location: string, left: string, right: string) => {
    const rest = (left.trim().replace(/[, ]+$/, '') + ' ' + right).trim();
    return { location, rest: rest ? rest + ending : '' };
  };

  // A clock may be followed by another "at" introducing a venue, or the
  // venue may come first. Take only a candidate anchored to a plan cue.
  for (const marker of body.matchAll(/(?:^| +)(?:at|in|inside|@) +|, */gi)) {
    const left = body.slice(0, marker.index).trim();
    const { name, tail } = splitPlace(body.slice(marker.index + marker[0].length));
    const cue = left.replace(together, '');
    const standalone = !left || meetingCue.test(cue);
    // "Can we do 4pm at Earls?" gives a time and venue without restating a day.
    const clock = cue.replace(/^(?:do|meet(?: up)?) /i, '');
    const timing = timingFragment(clock);
    if (
      !standalone &&
      !hasActivity(left) &&
      !timing &&
      !isDateCue(left.toLowerCase()) &&
      !changeCue.test(left)
    )
      continue;
    if (!plausible(name, true)) continue;
    if (mode === 'change' && !standalone && !signaled && !together.test(left) && !changeCue.test(left))
      continue;
    const prefix = standalone && !(mode === 'invitation' && hasActivity(left)) ? '' : timing ? clock : left;
    return finish(name, prefix, tail);
  }
  if (mode !== 'answer' && !signaled) return;
  const { name, tail } = splitPlace(direct);
  // "Let's do homework" and "how about dessert?" can sound like
  // offers without being destinations. Require stronger venue evidence
  // unless the speaker actually indicated a location.
  const destination =
    /^(?:go to|(?:location|venue|place|where|spot)(?: is|:)) |\b(?:location|venue|place|restaurant|spot) to /i.test(
      base,
    );
  if (!plausible(name, destination)) return;
  return finish(name, '', tail);
}
