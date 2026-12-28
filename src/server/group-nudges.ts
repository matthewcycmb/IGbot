import { routeOrigin } from './hugo-routes';
import type { PoolClient } from 'pg';
import type { Message } from '../planner';
import type { RemoteMessage } from '../provider';
import { availableBotAI, type BotAI, type BotInput } from './bot-ai';
import type { Thread } from './db';
import { nudgeText, planningQuestion, unsureReply } from './group-cues';

const silenceMs = 45_000;
const freshMs = 120_000;

// Pending rows only store a reference to the encrypted question. The same
// per-chat transaction that accepts a new message also supersedes old cues.
export async function scheduleNudge(
  c: PoolClient,
  t: Thread,
  latest: Message,
  now: string,
  admit: () => Promise<boolean>,
) {
  if (!t.bot_approved || !t.is_group || latest.replyTo || latest.senderId === 'owner') return false;
  if (!planningQuestion(latest.text)) return false;
  const sent = Date.parse(latest.at);
  const age = Date.parse(now) - sent;
  // Reserve the original sender's budget while the worker has their stable
  // identity. A later "idk" neither spends a second turn nor changes it.
  if (age >= -5000 && age < silenceMs && (await admit())) {
    await c.query(
      `INSERT INTO deliveries(chat_id,plan_id,revision,kind,due_at)
       SELECT $1::text,$2::text,1,'nudge',$3::timestamptz
       WHERE NOT EXISTS (
         SELECT 1 FROM deliveries WHERE chat_id=$1 AND kind='nudge'
           AND (status IN ('pending','sending') OR (status='sent' AND attempted_at>now()-interval '10 minutes'))
       ) ON CONFLICT DO NOTHING`,
      [t.id, latest.id, new Date(sent + silenceMs)],
    );
  }
  return true;
}

export async function advanceNudge(c: PoolClient, chatId: string, next?: Message) {
  const unsure = next && next.senderId !== 'owner' && unsureReply(next.text);
  if (unsure) {
    await c.query(
      `UPDATE deliveries SET due_at=least(due_at,$2::timestamptz+interval '3 seconds'),
         status=CASE WHEN $3::text IS NULL OR plan_id=$3 THEN status ELSE 'cancelled' END
       WHERE chat_id=$1 AND kind='nudge' AND status IN ('pending','sending')`,
      [chatId, next.at, next.replyTo],
    );
  } else {
    await c.query(
      `UPDATE deliveries SET status='cancelled'
       WHERE chat_id=$1 AND kind='nudge' AND status IN ('pending','sending')`,
      [chatId],
    );
  }
}

export function nudgeContext(
  history: Message[],
  id: string,
  handle: string | undefined,
  timeZone: string,
  now = Date.now(),
) {
  const index = history.findIndex((m) => m.id === id);
  const question = history[index];
  if (!handle || !question || question.senderId === 'owner' || question.replyTo) return;
  const kind = planningQuestion(question.text);
  const at = Date.parse(question.at);
  if (!kind || !(now >= at && now - at < freshMs)) return;
  const replies = history.slice(index + 1);
  if (replies.some((m) => m.senderId === 'owner' || (m.replyTo && m.replyTo !== id) || !unsureReply(m.text)))
    return;
  // Only the planning question and nearby context are useful to the model.
  // Represent uncertainty as a flag so it answers the question, not "idk".
  const input: BotInput = {
    history: history
      .slice(Math.max(0, index - 19), index + 1)
      .filter((m) => at - Date.parse(m.at) <= 900_000),
    addressed: true,
    handle,
    timeZone,
    direct: false,
    now: new Date(now).toISOString(),
    cue: { kind, uncertain: replies.length > 0 },
  };
  return { input, question, replies, kind };
}

type Cue = NonNullable<ReturnType<typeof nudgeContext>>;

// Unlike a direct request this path can never reach the action router,
// write plans, confirm attendance, or schedule a reminder.
export async function suggestNudge(cue: Cue, injected?: BotAI) {
  const fallback = () => nudgeText(cue.kind, cue.question.text);
  try {
    const ai = availableBotAI(injected);
    if (!ai) return fallback();
    const decision = await ai.decide(cue.input);
    if (decision.kind === 'answer') return decision.text;
    if (decision.kind === 'restaurant' && cue.kind === 'food') {
      if (!decision.area.trim()) return fallback();
      return await ai.restaurants(
        decision.area,
        decision.query,
        decision.limit,
        decision.order,
        routeOrigin(cue.input.history, cue.input.now),
      );
    }
  } catch {
    return fallback();
  }
}

// Require the original message and check *all* subsequent messages again
// immediately before the write, including replies whose webhook was missed.
export function stillOpen(cue: Cue, chatId: string, recent: RemoteMessage[], now = Date.now()) {
  const at = Date.parse(cue.question.at);
  if (now - at >= freshMs) return false;
  const known = new Map([cue.question, ...cue.replies].map((m) => [m.id, m]));
  let found = false;
  for (const m of recent) {
    if (m.chatId !== chatId) continue;
    const local = known.get(m.id);
    if (!local) {
      if (Date.parse(m.at) >= at) return false;
      continue;
    }
    if (m.self || m.text !== (local.voiceKey ?? local.text) || (m.replyTo && m.replyTo !== local.replyTo))
      return false;
    if (m.id === cue.question.id) found = true;
  }
  return found;
}
