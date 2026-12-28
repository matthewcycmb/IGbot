// Synthetic, billable web queries. No messaging or booking clients.
import OpenAI from 'openai';
import assert from 'node:assert/strict';
import { createBotAI, type BotInput } from '../src/server/bot-ai';
import { routeOrigin } from '../src/server/hugo-routes';
import { vancouverCheck } from '../src/server/vancouver-venues';

process.env.IGBOT_BENCHMARK = '1';
const ai = createBotAI(
  new OpenAI({
    maxRetries: 0,
    fetch: async (url, opts) => {
      const res = await fetch(url, opts);
      if (process.argv.includes('--debug') && res.ok) {
        const r = await res.clone().json();
        console.log(
          r.status,
          r.output.map((x: { type: string; action?: { type: string } }) => x.action?.type ?? x.type),
          r.output.at(-1)?.content?.[0]?.text?.slice(0, 900),
        );
      }
      return res;
    },
  }),
  vancouverCheck,
);

async function check(text: string) {
  const start = Date.now();
  const now = new Date(start).toISOString();
  const input: BotInput = {
    history: [{ at: now, id: 'demo', senderId: 'user', text }],
    now,
    handle: 'instabot1111111',
    addressed: true,
    timeZone: 'America/Vancouver',
  };
  const d = await ai.decide(input);
  const origin = routeOrigin(input.history, now);
  if (d.kind === 'restaurant') console.log({ d, origin });
  const answer =
    d.kind === 'restaurant'
      ? await ai.restaurants(d.area, d.query, d.limit, d.order, origin)
      : d.kind === 'answer'
        ? d.text
        : '';
  console.log({ text, answer, ms: Date.now() - start });
  assert.match(answer, /https:\/\//);
  assert.doesNotMatch(answer, /\u2014|\*\*/);
  if (text.includes('vegetarian')) {
    assert.match(answer, /veg|falafel|tofu|avocado|bean|mushroom|chickpea|plant|lentil|paneer/i);
    assert.match(answer, /min on foot from Hollywood Theatre/);
    assert.doesNotMatch(answer, /pizza/i);
  }
}
void (async () => {
  const samples = [
    "Hugo, quick test. We're at Hollywood Theatre in Kitsilano. Four of us, one vegetarian. No pizza. What should we eat?",
    'Hugo, where can we go bowling in Vancouver?',
    'Hugo, send the official link for Vancouver Aquarium',
  ];
  for (const sample of samples.slice(0, process.argv.includes('--food') ? 1 : 3)) {
    try {
      await check(sample);
    } catch (error) {
      console.error(error instanceof Error ? error.message.slice(0, 160) : 'Check failed');
      process.exitCode = 1;
    }
  }
})();
