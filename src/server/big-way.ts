// Public branch links from https://www.bigwayhotpot.com/canada-locations
// No guest data, arbitrary links or submission capability cross this boundary.
export const bigWayBranches = [
  ['Burnaby', '4300 Kingsway', 2979, true],
  ['Kingsway', '4250 Kingsway', 7289],
  ['Richmond', '4940 Number 3 Rd', 8273, true],
  ['Robson', '778 Robson St', 9043, true],
  ['Kerrisdale', '2145 W 41st Ave', 9371, true],
  ['Ackroyd', '8100 Ackroyd Rd', 2863, true],
  ['New Westminster', '800 Carnarvon St', 7862, true],
  ['West End', '1479 Robson St', 4561, true],
  ['Coquitlam', '2929 Barnet Hwy', 5065, true],
  ['Scarborough', '1571 Sandhurst Cir', 2983, true],
  ['UBC', '2155 Allison Rd', 2980, true],
  ['Langley', '20202 66 Ave', 5540],
  ['Lougheed', '3778 Grande Prom', 9987, true],
  ['K Town', '559 Bloor St W', 7057],
  ['Gilmore', '4172 Lougheed Hwy', 5947, true],
  ['Victoria', '1654 McKenzie Ave', 9912],
  ['North York', '4775 Yonge St', 5157],
  ['Olympic Village', '115 W 2nd Ave', 7795],
  ['North Vancouver', '116 Esplanade W', 8565],
  ['Markham', '5284 Hwy 7', 1250],
  ['Tsawwassen Mills', '5000 Canoe Pass Way', 3969],
  ['Park Royal', '796 Main St', 1490],
  ['Queen Street', '235 Queen St W', 4573],
  ['White Rock', '1436 Johnston Rd', 9455],
  ['Heartland', '5955 Latimer Dr', 5871],
  ['Robson Seymour', '570 Robson St', 7290],
] as const;
export const isBigWay = (s: string) => /\bbig[\s-]*way(?:\s*hot\s*pot)?\b/i.test(s.normalize('NFKC'));
const words = (s: string) =>
  ' ' +
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim() +
  ' ';
const prompt = 'Which Big Way location?';
// Also recognize older prompts that included the directory link.
export function isBranchQuestion(text: string | undefined) {
  return !!text?.startsWith(prompt);
}

type Branch = (typeof bigWayBranches)[number];
export const branchURL = ([, , id, force]: Branch) =>
  'https://gosnappy.io/lineup/?' + (force ? 'force=true&' : '') + 'storeId=' + id;

// The directory and Snappy use different address and merchant labels. Pin
// the observed exceptions to a store, never infer a match from a city or
// a partial business name. These records do not enable any branch.
type SnappyForm = {
  address: string;
  merchant?: string;
  max: 8 | 10;
};
export const snappyForms: Partial<Record<Branch[2], SnappyForm>> = {
  2979: { address: '7-4300 Kingsway Burnaby', merchant: 'Big Way Hot Pot 大味 (Burnaby)', max: 8 },
  8273: { address: '4940 No. 3 Rd #123 Richmond', merchant: 'Big Way Hot Pot 大味 (Richmond）', max: 10 },
  9043: { address: '778 Robson St Vancouver', max: 8 },
  9371: { address: '2145 W 41st Ave Vancouver', max: 8 },
  2863: { address: '8100 Ackroyd Rd Unit 175 Richmond', merchant: 'Big Way Hot Pot 大味 (Ackroyd)', max: 10 },
  2983: {
    address: '1571 Sandhurst Cir #105b Scarborough',
    merchant: 'Big Way Hot Pot 大味 (Scarborough)',
    max: 8,
  },
  2980: { address: '2155 Allison Rd #222 Vancouver', max: 8 },
  5540: { address: '20202 66 Ave #130 Langley Twp', merchant: 'Big Way Hot Pot 大味 (Langley)', max: 8 },
  9987: { address: '450-3778 Grande Promenade Burnaby', merchant: 'Big Way Hot Pot 大味 (Lougheed)', max: 8 },
  7057: { address: '559 Bloor St W Toronto', merchant: 'Big Way Hot Pot (K-town)', max: 8 },
  5947: { address: '4172 Lougheed Hwy. #236 Burnaby', max: 8 },
  9912: { address: '1654 McKenzie Ave Victoria', max: 8 },
  5157: { address: '4775 Yonge St #114 North York', max: 8 },
  1250: { address: '5284 Hwy 7 unit 3 Markham', max: 8 },
  3969: {
    address:
      'Anchor H. Unit 1& 2 5000 canoe pass way (Near No.3 Entry, 5000 Canoe Pass Wy Unit 1 & 2 Tsawwassen',
    merchant: 'Big Way Hot Pot (Tsawwassen)',
    max: 8,
  },
  1490: { address: '796 Main St, Park Royal S West Vancouver', max: 8 },
  4573: { address: '235 Queen St W Toronto', merchant: 'Big Way Hot Pot (Queen St)', max: 8 },
  9455: { address: '1436 Johnston Rd White Rock', max: 8 },
  5871: { address: '5955 Latimer Dr #3 Mississauga', max: 8 },
};

export function snappyPartyLimit(url: string) {
  const branch = bigWayBranches.find((b) => branchURL(b) === url);
  return branch ? (snappyForms[branch[2]]?.max ?? 10) : 0;
}

export function branchName(name: string, source: string) {
  return name === 'Coquitlam' && /\bcoquitlam cent(?:re|er)\b/i.test(source) ? 'Coquitlam Centre' : name;
}

function selection(raw: string): Branch | string {
  const text = words(raw).replace(/ (?:reservations?|booking|tables?) or (?:a )?(?:wait ?list|queue) /g, ' ');
  const numbered = bigWayBranches.filter(([, address]) => text.includes(' ' + address.split(' ')[0] + ' '));
  const names = bigWayBranches.filter(([name]) => text.includes(words(name)));
  const specific = names.filter(
    ([n]) =>
      n !== 'Burnaby' &&
      n !== 'Richmond' &&
      n !== 'Robson' &&
      n !== 'Kingsway' &&
      !(n === 'Lougheed' && (text.includes(' gilmore ') || / 4172 lougheed (?:hwy|highway) /.test(text))),
  );
  if (
    numbered.length > 1 ||
    specific.length > 1 ||
    (numbered.length && specific.length && numbered[0] !== specific[0]) ||
    /\b(?:or|either|both|instead|except|not)\b/.test(text)
  )
    return prompt;
  const branch = numbered[0] ?? specific[0];
  if (branch) return branch;
  if (text.includes(' robson ')) return prompt + ' There’s 570, 778 and 1479 Robson.';
  if (text.includes(' richmond ')) return prompt + ' 4940 Number 3 Rd or 8100 Ackroyd Rd?';
  if (text.includes(' burnaby ') || text.includes(' kingsway ')) return prompt + ' 4250 or 4300 Kingsway?';
  return prompt;
}

export function branchHandoff(branch: Branch, raw: string) {
  const [name, street] = branch;
  const where = branchName(name, raw);
  const intro = where !== name ? where + ', gotcha.' : 'Big Way ' + name + ' · ' + street + '.';
  return intro + ' Want to join the live waitlist on Snappy?\n' + branchURL(branch);
}

export function bigWayAnswer(raw: string) {
  const pick = selection(raw);
  return typeof pick === 'string' ? pick : branchHandoff(pick, raw);
}

// Only a branch selection can continue a previous request. A mention in
// an unrelated sentence must not turn a lookup into a new signup.
const branchReplies = new Set([
  ' coquitlam centre ',
  ' coquitlam center ',
  ...bigWayBranches.flatMap(([name, street]) =>
    [name, street, street.split(' ')[0], street.split(' ').slice(0, 2).join(' ')].map(words),
  ),
]);
export function branchSelection(raw: string) {
  if (raw.length > 75) return false;
  const value = words(raw)
    .replace(/^ (?:the |big ?way (?:hot ?pot )?)/, ' ')
    .replace(/ (?:one|please|pls) $/, ' ');
  return branchReplies.has(value);
}

export function requestedBranch(raw: string) {
  const pick = selection(raw);
  if (typeof pick !== 'string') return pick;
}

export function bigWayRequest(text: string, quote?: string) {
  const selection =
    isBranchQuestion(quote) &&
    /^[\p{L}\d .,'?!-]{2,52}$/u.test(text) &&
    bigWayBranches.some(
      ([name, address]) =>
        words(text).includes(words(name)) || words(text).includes(' ' + address.split(' ')[0] + ' '),
    );
  if (
    !selection &&
    (!isBigWay(text) ||
      !/\b(?:bookings?|book|tables?|reserve|reservations?|queue|wait\s*list|wait\s*time|line\s*up|join|link|address|location|sign us up|get (?:us|me) in)\b/i.test(
        text,
      ))
  )
    return;
  if (/\b(?:remind|cancel|stop|don['’]?t|do not|never|unsubscribe|already booked)\b/i.test(text)) return;
  return bigWayAnswer(text);
}

// An immediate answer to Hugo's own branch question only selects a public
// link. It never enters the action router as a booking instruction.
export function branchFollowUp(history: import('../planner').Message[], now: string) {
  const [previous, last] = history.slice(-2);
  if (!previous || previous.senderId !== 'owner' || last.replyTo || !isBranchQuestion(previous.text)) return;
  const age = Date.parse(now) - Date.parse(previous.at);
  if (!(
    age >= 0 &&
    age < 300000 &&
    Date.parse(last.at) >= Date.parse(previous.at) &&
    Date.parse(last.at) <= Date.parse(now)
  ))
    return;
  if (!branchSelection(last.text)) return;
  return bigWayRequest(last.text, previous.text);
}
