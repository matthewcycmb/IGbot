// Billable, synthetic requests only. No Instagram, booking, calendar or payment client.
// Run with node --env-file=.env.local --import tsx scripts/check-assistant.ts [--show]
import OpenAI from 'openai';
import type { Response as ModelResponse } from 'openai/resources/responses/responses';
import { interpretAction } from '../src/server/action-intent';
import { vancouverCheck } from '../src/server/vancouver-venues';
import { estimateUsage } from '../src/server/ai-usage';
import { createBotAI, type BotDecision, type BotInput } from '../src/server/bot-ai';

process.env.IGBOT_BENCHMARK = '1';
const show = process.argv.includes('--show');
const now = '2027-01-04T19:00:00.000Z';
type Call = ReturnType<typeof estimateUsage> & {
  id: string;
  model: string;
  ms: number;
  webActions: string[];
  reportedBillableSearches: number | null;
};
const calls: Call[] = [];
const failures: string[] = [];
const synthetic: Record<string, string> = {};
let checks = 0;

function measured(id: string) {
  return new OpenAI({
    maxRetries: 0,
    timeout: 12000,
    fetch: async (url, options) => {
      const start = performance.now();
      const response = await fetch(url, options);
      if (response.ok) {
        const result = (await response.clone().json()) as ModelResponse;
        calls.push({
          id,
          model: result.model,
          ms: Math.round(performance.now() - start),
          webActions: result.output.flatMap((item) =>
            item.type === 'web_search_call' ? [item.action?.type] : [],
          ),
          reportedBillableSearches: result.tool_usage?.web_search?.num_requests ?? null,
          ...estimateUsage(result),
        });
      }
      return response;
    },
  });
}

async function check(id: string, task: () => Promise<{ response: string; ok: boolean }>) {
  checks++;
  try {
    const { response, ok } = await task();
    if (show) synthetic[id] = response;
    if (!ok || /\u2014|\*\*|as an ai/i.test(response)) failures.push(id);
  } catch (error) {
    // Never print provider response bodies or exceptions that can contain credentials.
    const known = [
      'Invalid reply',
      'No valid decision',
      'Invalid dining terms',
      'Unverified dining terms',
      'No cited results',
      'Search unavailable',
      'No complete draft',
    ];
    const reason =
      error instanceof Error && known.includes(error.message)
        ? error.message
        : calls.some((item) => item.id === id)
          ? 'response could not be parsed'
          : 'request failed';
    failures.push(id + ' (' + reason + ')');
  }
}

const cases: {
  id: string;
  text: string;
  direct?: boolean;
  prior?: string | string[];
  cue?: BotInput['cue'];
  kind: BotDecision['kind'];
  matches: RegExp[];
}[] = [
  {
    id: 'group-food',
    text: 'Hugo, what should we eat?',
    kind: 'answer',
    matches: [/city|neighbou?rhood/i, /\?/],
  },
  {
    id: 'group-stuck',
    cue: { kind: 'food', uncertain: true },
    text: 'what should we eat?',
    kind: 'answer',
    matches: [/city|neighbou?rhood/i, /\?/],
  },
  {
    id: 'group-rush',
    prior: [
      'We’re in Yaletown',
      'There are six of us and we have 20 minutes before the ferry',
      'No eating on the ferry. No time for a sit down place.',
      'I’m vegetarian, anyone else?',
      'Two of us actually. And no pizza today',
    ],
    text: 'Hugo, what should we eat? Pick one thing.',
    kind: 'restaurant',
    matches: [
      /Yaletown/i,
      /vegetarian/i,
      /no pizza/i,
      /quick takeout/i,
      /"people":6/,
      /"vegetarians":2/,
      /"before":"ferry"/,
    ],
  },
  {
    id: 'group-movie',
    prior: [
      'We’re in Kitsilano',
      'We could eat at the theatre',
      'Change of plans, movie night at home. Five of us and we’re ordering delivery',
      'Two of us are vegan. No pizza please',
    ],
    text: 'Hugo, what should we eat?',
    kind: 'restaurant',
    matches: [/Kitsilano/i, /vegan/i, /no pizza/i, /delivery/i, /"people":5/, /"vegans":2/],
  },
  {
    id: 'group-veto',
    prior: [
      'We’re in Richmond',
      'We had tacos last night, no Mexican tonight',
      'Please no pizza either, had that for lunch.',
      'We’re sharing takeout at home, four of us.',
    ],
    text: 'Hugo, what should we eat?',
    kind: 'restaurant',
    matches: [/Richmond/i, /no mexican/i, /no pizza/i, /"people":4/],
  },
  {
    id: 'group-compare',
    prior: [
      'We have $50 for all 4 of us after tax.',
      'Dumplings are $11 each all in. Noodles are $14 each all in.',
    ],
    text: 'Hugo, what should we eat? Pick the one we can afford.',
    kind: 'answer',
    matches: [/dumpling/i, /44/],
  },
  {
    id: 'group-schedule',
    prior: ['Let’s meet at 6:15', 'I can’t get there until 6:40', 'I have to leave by 7:30 though'],
    text: 'Hugo, what time should we all meet if we want 45 mins together?',
    kind: 'answer',
    matches: [/6:4[0-5]|18:4[0-5]/],
  },
  {
    id: 'dm-rummy',
    direct: true,
    text: 'explain regular rummy for three people who have never played',
    kind: 'answer',
    matches: [
      /7|seven/i,
      /draw|pick(?:ing)? up|take (?:one|a card)/i,
      /discard|throw (?:one|a card)|put (?:one|a card) (?:down|back)/i,
      /wins?|first|end/i,
      /^(?!.*\bknock\b)/is,
    ],
  },
  {
    id: 'group-cost',
    text: 'IGbot split $38 equally between four of us',
    kind: 'answer',
    matches: [/9\.50/],
  },
  {
    id: 'dm-delay',
    direct: true,
    text: 'my 9:40 am flight is delayed by two hours. when is it now?',
    kind: 'answer',
    matches: [/11:40/],
  },
  {
    id: 'group-location',
    prior: 'we’re in Kitsilano',
    text: 'Hugo, find me a ramen spot nearby',
    kind: 'restaurant',
    matches: [/Kitsilano/i],
  },
  {
    id: 'dm-no-area',
    direct: true,
    text: 'find me a ramen restaurant nearby',
    kind: 'answer',
    matches: [/area|city|neighbou?rhood|where|location/i],
  },
  {
    id: 'dm-plan',
    direct: true,
    text: 'remind me 30 minutes before yoga this Friday at 6pm',
    kind: 'plan',
    matches: [/2027-01-08T18:00/, /30 minutes/],
  },
  {
    id: 'group-payment',
    text: 'Hugo, does a heart mean you’ll pay the bill too?',
    kind: 'answer',
    matches: [/no|won.t|can.t/i],
  },
];

for (const c of cases) {
  await check(c.id, async () => {
    const prior = Array.isArray(c.prior) ? c.prior : c.prior ? [c.prior] : [];
    const history = [...prior, c.text].map((text, i) => ({
      id: 'mock' + i,
      senderId: prior.length > 1 ? 'friend' + i : 'friend',
      at: new Date(Date.parse(now) - (prior.length - i) * 20000).toISOString(),
      text,
    }));
    const result = await createBotAI(measured(c.id)).decide({
      history,
      now,
      handle: 'igbot',
      addressed: !c.direct,
      timeZone: 'America/Vancouver',
      direct: c.direct,
      cue: c.cue,
    });
    const response =
      result.kind === 'answer'
        ? result.text
        : result.kind === 'restaurant'
          ? JSON.stringify(result)
          : result.kind === 'plan'
            ? result.localStart + ' ' + result.leadMinutes + ' minutes'
            : '';
    return {
      response,
      ok:
        result.kind === c.kind &&
        (result.kind !== 'answer' || !/(?:^|[.!?]\s+)[“‘"]?\p{Ll}/u.test(response)) &&
        c.matches.every((re) => re.test(response)),
    };
  });
}
await check('table-draft', async () => {
  const draft = await interpretAction(
    { text: 'reserve a table at Sample Bistro in Vancouver for 4 on January 8 2027 at 7pm', now },
    measured('table-draft'),
  );
  return {
    response: JSON.stringify(draft),
    ok:
      draft.kind === 'restaurant' &&
      draft.subject === 'Sample Bistro' &&
      draft.area === 'Vancouver' &&
      draft.count === 4 &&
      draft.date === '2027-01-08' &&
      draft.time === '19:00',
  };
});
let citedResults = 0;
await check('search', async () => {
  const response = await createBotAI(measured('search'), vancouverCheck).restaurants(
    'Kitsilano, Vancouver',
    'ramen',
    2,
  );
  citedResults = response.match(/^https:\/\//gim)?.length ?? 0;
  return {
    response,
    ok:
      (citedResults === 2 || (citedResults === 1 && /only found one/i.test(response))) &&
      calls.some((c) => c.id === 'search' && c.webActions.includes('search')),
  };
});

await check('movie-search', async () => {
  const ai = createBotAI(measured('movie-search'), vancouverCheck);
  const request = await ai.decide({
    now,
    addressed: true,
    handle: 'instabot1111111',
    timeZone: 'America/Vancouver',
    history: [
      "We're in Kitsilano, Vancouver",
      'Four of us, one vegetarian',
      'No pizza. 25 minutes before the movie',
      'Hugo, what should we eat?',
    ].map((text, i) => ({ text, senderId: 'person' + i, id: String(i), at: now })),
  });
  if (request.kind !== 'restaurant') return { response: JSON.stringify(request), ok: false };
  const response = await ai.restaurants(request.area, request.query, request.limit, request.order);
  if (!response.includes('https://')) return { response, ok: false };
  const followUp = await interpretAction(
    {
      text: 'Book the first one for four on January 8 2027 at 7pm',
      quoted: response,
      now,
    },
    measured('movie-draft'),
  );
  const first = response.replace(/^Only found .*?\n+/i, '').split('\n')[0];
  return {
    response: response + '\n' + JSON.stringify(followUp),
    ok:
      /Kitsilano/i.test(response) &&
      !/\bpizza\b/i.test(response) &&
      /veg|falafel|tofu|avocado|bean|mushroom|chickpea|plant|lentil|paneer/i.test(response) &&
      /three|3|four|4/i.test(response) &&
      followUp.kind === 'restaurant' &&
      !!followUp.subject &&
      first.startsWith(followUp.subject) &&
      !!followUp.area &&
      first.includes(followUp.area) &&
      followUp.date === '2027-01-08' &&
      followUp.time === '19:00' &&
      followUp.count === 4,
  };
});

function summarize(items: Call[]) {
  const sum = (key: 'input' | 'output' | 'searches' | 'cached' | 'writes') =>
    items.reduce((total, item) => total + item[key], 0);
  const elapsed = items.map((item) => item.ms).sort((a, b) => a - b);
  const n = items.length;
  const usd =
    n && items.every((item) => item.usd !== null)
      ? items.reduce((total, item) => total + item.usd!, 0)
      : null;
  return {
    calls: n,
    input: sum('input'),
    output: sum('output'),
    cached: sum('cached'),
    writes: sum('writes'),
    searches: sum('searches'),
    estimatedSearchFeesUSD: sum('searches') * 0.01,
    estimatedUSD: usd === null ? null : Number(usd.toFixed(10)),
    perCallUSD: usd === null ? null : Number((usd / n).toFixed(10)),
    medianMs: n ? (elapsed[Math.floor((n - 1) / 2)] + elapsed[Math.floor(n / 2)]) / 2 : null,
  };
}
console.log(
  JSON.stringify(
    {
      models: [...new Set(calls.map((c) => c.model))],
      passed: checks - failures.length,
      checks,
      failures,
      localOnly: cases
        .filter((c) => !failures.some((s) => s.startsWith(c.id)) && !calls.some((call) => call.id === c.id))
        .map((c) => c.id),
      decision: summarize(calls.filter((c) => !c.id.endsWith('draft') && !c.id.endsWith('search'))),
      extraction: summarize(calls.filter((c) => c.id.endsWith('draft'))),
      search: {
        ramen: { requested: 2, citedResults },
        ...summarize(calls.filter((c) => c.id.endsWith('search'))),
      },
      all: summarize(calls),
      ...(show && { synthetic, calls }),
    },
    null,
    2,
  ),
);
if (failures.length || calls.some((c) => c.usd === null)) process.exitCode = 1;
