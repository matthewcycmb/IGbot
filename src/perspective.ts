// Only for a participant's own words being folded into a reply. Hugo's
// finished sentences, form fields, names and external actions stay untouched.
type Subject = 'you' | 'they';
const forms = {
  you: { object: 'you', possessive: 'your', independent: 'yours', reflexive: 'yourself' },
  they: { object: 'them', possessive: 'their', independent: 'theirs', reflexive: 'themselves' },
};

// Match quoted speech, code and identifiers before looking for pronouns.
// Single quotes in words like "I'm" and "Sam's" aren't opening quotes.
const fragments =
  /"[^"]*"|“[^”]*”|\x60[^\x60]*\x60|(?<![\p{L}\p{N}])['‘](?:[^'’]|['’](?=\p{L}))*['’](?!\p{L})|(?:https?:\/\/|www\.|[@#])\S+|(?<![\p{L}\p{M}\p{N}_])((?:i|we)(?:['’](?:m|re|d|ll|ve)| (?:am|was))?|myself|ourselves|mine|ours|my|our|me|us)(?![\p{L}\p{M}\p{N}_])/giu;

export function speakerWords(text: string, author: Subject = 'you', group: Subject = author) {
  let personal = false;
  const words = text.replace(fragments, (fragment, pronoun: string | undefined, at: number) => {
    if (!pronoun || pronoun === 'US') return fragment;
    const word = pronoun.toLowerCase().replace('’', "'");
    const before = text.slice(0, at);
    // "Meet my sister at My Thai" uses a possessive and a proper name.
    if (
      /^(My|Our)$/.test(pronoun) &&
      /\b(?:at|to|from|in|by|near|outside|inside) $/i.test(before) &&
      /^ \p{Lu}/u.test(text.slice(at + pronoun.length))
    )
      return fragment;
    if (word === 'mine' && (/\b(?:a|the|this|that|gold|coal|salt|to) $/i.test(before) || at === 0))
      return fragment;
    const plural = /^(?:we|our|us)/.test(word);
    if (!plural) personal = true;
    const subject = plural ? group : author;
    const form = forms[subject];
    switch (word) {
      case 'i am':
        return subject + ' are';
      case 'i was':
      case 'we was':
        return subject + ' were';
      case 'me':
      case 'us':
        return form.object;
      case 'my':
      case 'our':
        return form.possessive;
      case 'mine':
      case 'ours':
        return form.independent;
      case 'myself':
        return form.reflexive;
      case 'ourselves':
        return subject === 'you' ? 'yourselves' : 'themselves';
      case "i'm":
      case "we're":
        return subject + '’re';
      default:
        return subject + word.replace(/^(?:i|we)/, '').replace("'", '’');
    }
  });
  return { words, personal };
}

// A shared list or plan doesn't carry the author's display name. Quote a
// personal reference instead of assigning their belongings to a different reader.
export function displayFragment(text: string, own: boolean) {
  const { words, personal } = speakerWords(text);
  return !own && personal ? '“' + text + '”' : words;
}
