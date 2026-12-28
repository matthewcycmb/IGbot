// The name is a conversational alias. The configured Instagram handle
// remains the identity used to link and verify the account.
const namePattern = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_. -]{0,39}$/u;
const handlePattern = /^[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/i;
const greeting = /^(?:(?:hey|hi|hello|yo|ok(?:ay)?|sup)(?: there)?[,!\s]*)?$/i;
// In "right hugo" the name is the addressee. Keep this exception at the
// end of a check-in so it doesn't apply to statements about someone else.
const checkIn = /(?:^|\s)(?:right|correct|thoughts|agree|is (?:that|this) true|(?:you|u) there)$/i;
// An auxiliary can start a question ("Hugo can I ...") or describe a
// person ("Hugo can swim"). Only lift the third-person guard for questions.
function directQuestion(after: string) {
  const words = after
    .trim()
    .replace(/[?!.]+$/, '')
    .split(/\s+/);
  const [verb, subject] = words;
  if (/^got$/i.test(verb)) return /^any$/i.test(subject);
  if (!/^(?:is|was|has|will|can|did|does)$/i.test(verb)) return false;
  if (/^(?:i|we|you|u|he|she|they|it|this|that|there|anyone|someone|these|those|\d+)$/i.test(subject))
    return true;
  if (!/\?\s*$/.test(after)) return false;
  // "is a dog?" describes Hugo. "is a dog a mammal?" asks him something.
  if (/^(?:is|was|has)$/i.test(verb)) return words.length >= 4 && /^(?:the|a|an|my|our|your)$/i.test(subject);
  return words.length >= 3;
}
const reference =
  /\b(?:add|added|ask|asked|called|invite|invited|mention|mentioned|name|named|tag|tagged|tell|told|using|heard from|according to|thanks to|talking about)\s*$/i;
const identityQuestion = /\b(?:who|what)(?: is|['’]s)\s*$/i;
const reported =
  /^(?:said|says|told|asked|wrote|sent|gave|answered|replied|helped|recommended|suggested|has been|will be|(?:is|was|isn['’]?t|wasn['’]?t) (?:so|really|great|awesome|here|back|online|offline|working|broken))\b/i;

function matcher(handle: string) {
  const name = process.env.IGBOT_NAME?.trim().replace(/^@/, '').replace(/\s+/g, ' ');
  const names = new Set([handle, 'Hugo', 'IGbot', 'IG bot', 'Instabot', 'Insta bot']);
  if (name && namePattern.test(name)) names.add(name);
  const choices = [...names]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replaceAll('.', '\\.').replaceAll(' ', '[ \\t]+'))
    .join('|');
  // Match a whole name only. Dots inside Instagram handles are significant.
  return new RegExp(
    String.raw`(?<![\p{L}\p{M}\p{N}_.@#/-])@?(?:${choices})(?![\p{L}\p{M}\p{N}_@/-]|\.[\p{L}\p{N}_]|['’]s\b)`,
    'giu',
  );
}

// Preserve an empty request for a bare call. Undefined means this message
// should go through the quiet group conversation rules.
export function addressedText(text: string, handle: string): string | undefined {
  if (!handlePattern.test(handle) || handle.includes('..')) return;
  for (const match of text.matchAll(matcher(handle))) {
    // Treat the advertised @hugo shortcut like a spoken name. Keep actual
    // account mentions separate and ignore tags for all other aliases.
    const tag = match[0].toLowerCase();
    const actualMention = tag === '@' + handle.toLowerCase();
    if (tag.startsWith('@') && !actualMention && tag !== '@hugo') continue;
    if (tag === 'hugo' || (tag === '@hugo' && !actualMention)) {
      const before = text.slice(0, match.index).trimEnd();
      const after = text.slice(match.index + match[0].length);
      if (
        tag === 'hugo' &&
        /^(?: +)(?:is|was|has|had|went|told|said|says|wants|needs|will|can|arrived|likes|sent|and|or|just|got|did|made|knows|saw|came|lives|thinks|ate|does|won|brought|joined|texts?)\b/i.test(
          after,
        ) &&
        !directQuestion(after)
      )
        continue;
      if (
        !greeting.test(before) &&
        !/[,!?]$/.test(before) &&
        !/^\s*[,!?:]/.test(after) &&
        !/^(?:what|where|when|how|why|can|could|would|will|which|any)\b/i.test(before) &&
        !(/^[!?.\s]*$/.test(after) && checkIn.test(before))
      )
        continue;
      if (
        /\b(?:with|by|to|about|met|like|saw|from|for|waiting on|ask|meet|bring|find|know|is|did|does|of|at|and|or|see|called|tell|name|invite|the right)\s*$/i.test(
          before,
        )
      )
        continue;
    }
    const before = text.slice(0, match.index);
    const left = before.trim();
    const right = text.slice(match.index! + match[0].length).trim();
    if (/(?:https?:\/\/|www\.|[/?=#@])\S*$/i.test(before)) continue;
    // Keep the subject of an identity question. A literal @mention in
    // reported speech should also get a reply, without rewriting it as
    // a direct command. Callers can distinguish this by text equality.
    if (identityQuestion.test(left)) return text;
    if (
      /["“‘'`>]\s*(?:(?:hey|hi|hello|yo|ok(?:ay)?|sup)[,!\s]+)?$/iu.test(before) ||
      reference.test(left) ||
      reported.test(right)
    ) {
      if (actualMention) return text;
      continue;
    }
    if (greeting.test(left)) return right.replace(/^[,!:;?.\s-]+/, '');
    const prefix = left.replace(/[,;:]+$/, '').trimEnd();
    if (/^[!?.]*$/.test(right)) return prefix + (/[!?.]$/.test(prefix) ? '' : right);
    return prefix + ' ' + right.replace(/^[,:;]+\s*/, '');
  }
}
