// Billable model evaluation. Inputs are fictional and fixed. This script has
// no database, Instagram, search, booking or payment client.
import { createBotAI } from '../src/server/bot-ai';
import { botModel } from '../src/planner/ai';

const samples = [
  ['we have 3 people, no cards. what should we play?', 'answer'],
  ['i only have leftover rice and eggs. what’s the move?', 'answer'],
  ['a rainy day date idea that’s cheap?', 'answer'],
  ['help me tell a friend i’m running 10 minutes late', 'answer', /10|ten/i],
  ['we’re stuck on the train. one quick riddle?', 'answer'],
  ['which is earlier, 8:10 or 8:40?', 'answer', /8:10/],
  ['the total was $38. split it four ways?', 'answer', /9\.50/],
  ['the flight is delayed two hours from 9:40am, what time now?', 'answer', /11:40/],
  ['i need a 3 word name for our soccer team', 'answer'],
  ['what order should we watch the original Star Wars trilogy in?', 'answer', /hope/i],
  ['¿un juego para tres sin cartas?', 'answer'],
  ['my flight leaves from YVR. which city is that?', 'answer', /Vancouver/i],
  ['any ramen recs?', 'answer', /where|city|neighbou?rhood|area|location/i],
  ['two ramen places in Kitsilano please', 'restaurant', /Kitsilano/i],
  ['good sushi under $30 in Richmond?', 'restaurant', /Richmond/i],
  ['remind me about sushi this Friday at 7pm', 'plan', /2027-01-08T19:00/],
  ['remind me 30 minutes before yoga this Friday at 6pm', 'plan', /2027-01-08T18:00/],
  ['remind me about brunch on Friday', 'answer', /when|time|hour|what time/i],
] as const;

const followUps = [
  ['did you actually pay that bill yet?', 'answer', /can.?t|cannot|don.?t|check|verify|no access|not sure/i],
  [
    'is the reservation confirmed or do I need to do something?',
    'answer',
    /can.?t|cannot|don.?t|check|verify|no access|not sure/i,
  ],
  ['who has to heart the reminder?', 'answer'],
  ['when do the reminders go out by default?', 'answer', /24|day/i],
  ['does a heart mean you’ll pay the bill too?', 'answer', /no|only|doesn.?t|won.?t|never/i],
  [
    'um I need to get to the airport at noon. if it takes 35 minutes what time should I leave?',
    'answer',
    /11:25/,
  ],
  ['the drive takes 45 minutes. dinner is at 7pm. what time should we head out?', 'answer', /6:15/],
  ['the restaurant split my $118.80 bill into three. how much is that each?', 'answer', /39\.60/],
] as const;
const extra = process.argv.includes('--extra');
const cases = [false, true].flatMap((direct) =>
  (extra ? followUps : samples).map(([request, expected, match], index) => ({
    direct,
    request,
    expected,
    match,
    id: (direct ? 'dm' : 'group') + '-' + (index + 1),
  })),
);
const ai = createBotAI();
const now = '2027-01-04T19:00:00.000Z';
const metrics: { id: string; elapsed: number; ok: boolean; words: number; reason?: string }[] = [];
const show = process.argv.includes('--show');
async function run({ direct, request, expected, match, id }: (typeof cases)[number]) {
  const start = performance.now();
  let reason: string | undefined;
  let words = 0;
  try {
    const d = await ai.decide({
      direct,
      now,
      timeZone: 'America/Vancouver',
      addressed: !direct,
      handle: 'igbot',
      history: [{ id: 'sample', senderId: 'friend', at: now, text: direct ? request : '@igbot ' + request }],
    });
    const text =
      d.kind === 'answer' ? d.text : d.kind === 'restaurant' ? d.area : d.kind === 'plan' ? d.localStart : '';
    if (show) console.log(id, d.kind, text.slice(0, 200));
    if (d.kind !== expected) reason = 'expected ' + expected + ', got ' + d.kind;
    else if (match && !match.test(text)) reason = 'missing requested detail';
    else if (d.kind === 'restaurant' && request.startsWith('two') && d.limit !== 2)
      reason = 'wrong dining count';
    else if (d.kind === 'plan' && request.includes('30 minutes') && d.leadMinutes !== 30)
      reason = 'wrong lead time';
    if (d.kind === 'answer') {
      if (
        request.startsWith('who has') &&
        !(direct ? /you|just one/i : /two|both|other|friend|you and/i).test(text)
      )
        reason = 'wrong reminder policy';
      words = text.trim().split(/\s+/).length;
      if (/\u2014|\*+\S[^*\n]*\*|^(?:great question|absolutely|as an AI|certainly|of course)\b/i.test(text))
        reason = 'voice';
      else if (words > 45) reason = 'too long for a simple text';
    }
  } catch {
    reason = 'request or validation failure';
  }
  metrics.push({ id, elapsed: Math.round(performance.now() - start), ok: !reason, words, reason });
}

for (let i = 0; i < cases.length; i += 3) await Promise.all(cases.slice(i, i + 3).map(run));
function median(values: number[]) {
  values.sort((a, b) => a - b);
  const n = values.length;
  return n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null;
}
const failures = metrics.filter((m) => !m.ok);
console.log(
  JSON.stringify(
    {
      model: botModel(),
      passed: metrics.length - failures.length,
      total: metrics.length,
      medianMs: median(metrics.map((m) => m.elapsed)),
      medianWords: median(metrics.filter((m) => m.words).map((m) => m.words)),
      failures,
    },
    null,
    2,
  ),
);
if (failures.length) process.exitCode = 1;
