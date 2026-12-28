export const speakerGuidance =
  'Speak as Hugo to the person asking. Track who said and owns what. Refer to their “my exam” as “your exam”, never as yours. Keep other people distinct in groups. Preserve names, exact quotes and requested drafts. Answer naturally instead of parroting the request.';

// Called after AI validation and at delivery, including replies from rules.
// The second pass must not change anything the first pass already formatted.
type Voice = 'chat' | 'update' | 'venue';

const weekday = /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/;
const month = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)$/;
const abbreviation =
  /\b(?:e\.g|i\.e|mr|mrs|ms|dr|prof|st|vs|approx|dept|fig|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;

function endsSentence(line: string, at: number) {
  const before = line.slice(Math.max(0, at - 10), at + 1);
  if (abbreviation.test(before)) return false;
  if (/\b[ap]\.m\.$/i.test(before)) {
    return !/^\s+(?:at|in|on|to|or|and|for|by|until|tomorrow|today|tonight)\b/i.test(line.slice(at + 1));
  }
  return true;
}

// Treat addresses, commands, handles and inline code as whole tokens. Their
// case and punctuation can be meaningful even when they start a sentence.
const tokens =
  /\x60[^\x60]*\x60|(?:https?:\/\/|www\.)\S+|[\w.+-]{1,64}@[\w.-]+|[@#/]\w[\w.-]*|\.+(?=[\s”’"'\])}]|$)|[!?…。！？؟]+|[\p{L}\p{M}\p{N}]+/giu;

function cleanLine(line: string, kind: Voice) {
  const clean = line
    .replace(/(?:https?:\/\/|www\.)\S+|[ \t]*\u2014+[ \t]*/giu, (part, at, source) => {
      if (/^(?:https?:|www\.)/i.test(part)) return part.replaceAll('\u2014', '%E2%80%94');
      if (!at || at + part.length === source.length) return '';
      return /[.!?,]/.test(source[at - 1]) ? ' ' : '. ';
    })
    .trim();
  let start = true;
  return clean.replace(tokens, (token: string, at: number) => {
    if (/^[.!?…。！？؟]/u.test(token)) {
      start = token !== '.' || endsSentence(clean, at);
      return token;
    }
    const capitalize =
      start ||
      (kind === 'update' &&
        (weekday.test(token) || (month.test(token) && /^ \d{1,2}\b/.test(clean.slice(at + token.length)))));
    start = /[.!?…。！？؟]$/u.test(token);
    if (!capitalize || !/^[\p{L}\p{M}\p{N}]+$/u.test(token)) return token;
    // Keep existing names like iPhone and eBay, numeric amounts and codes.
    return token.replace(/^\p{Ll}(?!\p{Lu})/u, (letter) => letter.toUpperCase());
  });
}

export function chatVoice(text: string, kind: Voice = 'chat'): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => cleanLine(line, kind))
    .join('\n');
}
