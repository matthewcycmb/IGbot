// Match a complete, self-contained question. Extra instructions, other
// charges, dates or ambiguous units belong on the normal conversation path.
const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const quantity = (s: string) => (/^[1-9]\d{0,2}$/.test(s) ? Number(s) : words.indexOf(s));
const count = (n: number) => words[n] ?? String(n);
const money = (cents: number) => '$' + Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');

function splitBill(q: string) {
  const bill = /^([^$]*)\$(0|[1-9]\d{0,4})(?:\.(\d{1,2}))?(.*)$/.exec(q);
  if (!bill) return;
  const [, prefix, dollars, cents = '', end] = bill;
  let shares: string;
  if (/^(?:the restaurant )?split (?:(?:my|our|the|a) )?(?:bill of )?$/.test(prefix)) {
    if (!end.startsWith(' ')) return;
    if (prefix.startsWith('the restaurant') && !end.includes('how much')) return;
    shares = end.replace(/^ (?:bill )?/, '');
  } else if (/^(?:(?:the |our )?(?:total|bill) (?:was|is) )?$/.test(prefix)) {
    const split = /^(?:[.,]? (?:split(?: it)?|divided by) | ?[÷/] ?)(.+)$/.exec(end);
    if (!split) return;
    shares = split[1];
  } else return;
  const party =
    /^(?:(?:evenly|equally) )?(?:(?:between|among|across|into|for|by) )?(\w+)(?:[ -](?:people|ppl|ways|of us|friends))?(?: (?:evenly|equally))?(?:[.,]? how much (?:is that )?each)?$/.exec(
      shares,
    );
  if (!party) return;
  const people = quantity(party[1]);
  const total = Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
  if (people < 2 || people > 99 || total < people) return;
  // Allocate every cent exactly once, even when the shares differ by a penny.
  const share = Math.floor(total / people);
  const extra = total % people;
  if (!extra) return 'That’s ' + money(share) + ' each.';
  const high = extra === 1 ? 'One person pays' : count(extra) + ' people pay';
  const low = people - extra === 1 ? 'person pays' : count(people - extra) + ' pay';
  const first = high[0].toUpperCase() + high.slice(1);
  return `${first} ${money(share + 1)} and the other ${low} ${money(share)}.`;
}

function clockMath(q: string) {
  // Only calculate the supplied offset. A live flight status or a request
  // to change a plan is never answered by this calculation.
  const delay =
    /^(?:my|our|the) (?:([^,]+) )?flight (?:is |was |got )?delayed (?:by )?([a-z0-9]+ (?:hours?|minutes?|hrs?|mins?))(?: from ([^,]+?))?[.,] (?:when is it now|what time (?:is it )?now)$/.exec(
      q,
    );
  if (delay) {
    if (!!delay[1] === !!delay[3]) return;
    q = delay[2] + ' after ' + (delay[1] ?? delay[3]);
  } else {
    // A bare duration can be a reply to a reminder clarification.
    const question = /^what(?:['’]s| is| time is) (.+)$/.exec(q);
    if (!question) return;
    q = question[1];
  }
  q = q.replace(/^an hour /, 'one hour ').replace(/^a minute /, 'one minute ');
  const offset =
    /^([a-z0-9]+) (hours?|minutes?|hrs?|mins?) (before|after) (1[0-2]|[1-9])(?::([0-5]\d))? ?([ap]m)$/.exec(
      q,
    );
  if (!offset) return;
  const [, amount, unit, direction, hour, minute = '00', period] = offset;
  const hours = unit.startsWith('h');
  const n = quantity(amount);
  const delta = n * (hours ? 60 : 1);
  if (delta <= 0 || delta >= 1440) return;
  const start = (Number(hour) % 12) * 60 + Number(minute) + (period === 'pm' ? 720 : 0);
  const finish = start + (direction === 'before' ? -delta : delta);
  const day = finish < 0 ? ' the day before' : finish >= 1440 ? ' the next day' : '';
  const t = (finish + 1440) % 1440;
  const result =
    String(Math.floor(t / 60) % 12 || 12) + ':' + String(t % 60).padStart(2, '0') + (t >= 720 ? 'pm' : 'am');
  const duration = amount + ' ' + (hours ? 'hour' : 'minute') + (n === 1 ? '' : 's');
  return result + day + ', ' + duration + ' ' + direction + ' ' + hour + ':' + minute + period + '.';
}

export function chatCalculation(text: string) {
  if (text.length > 160 || /[\r\n]/.test(text)) return;
  const q = text
    .trim()
    .toLowerCase()
    .replace(/ +/g, ' ')
    .replace(/(?: (?:please|pls))?[.?!]*$/, '');
  if (!q.includes('$')) return clockMath(q);
  const group =
    /^(?:quick test[.,] )?if (\w+) (?:of us|people|friends) split (?:a |an |the )?(\$\d+(?:\.\d{1,2})?) (?:dinner |lunch |restaurant )?bill (?:evenly|equally),? how much (?:does each person pay|do we each pay|is that each)$/.exec(
      q,
    );
  if (group) return splitBill('split ' + group[2] + ' among ' + group[1]);
  return splitBill(
    q.replace(/^(?:(?:can|could|would) (?:you|u) (?:please )?|please |what(?:['’]s| is) )/, ''),
  );
}
