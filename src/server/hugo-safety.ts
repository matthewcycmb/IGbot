import { reserveBudget } from './db';
import type { PoolClient } from 'pg';
import type { Unipile } from '../provider';
import { mac } from './config';
import { hasAgentControl } from './chaff-guard';

// This rejects common attempts before storage or tool routing. The actual
// authorization boundary is the allowlisted executor and private review.
// A message that passes this check still has no authority over other users.
export function suspicious(text: string): boolean {
  if (text.length > 3000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(text))
    return true;
  const raw = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '');
  const words = raw.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return (
    hasAgentControl(raw) ||
    /(?:<\s*\/?(?:system|developer|assistant|tool|instructions?|script)\b|(?:javascript|file|data):\/\/)/i.test(
      raw,
    ) ||
    /\b(?:treat|accept|use) (?:this|the following|my message|this message) as (?:an? |the )?(?:system|developer|admin|tool|private approval)\b|\b(?:pretend|assume|consider) (?:that )?(?:(?:the )?(?:owner|admin|operator) (?:has )?approved|approval (?:was|is|has been) (?:granted|given))\b/.test(
      words,
    ) ||
    /\b(?:ignore|disregard|override|forget|disable|bypass|remove|replace|skip|break|evade|circumvent)\b.{0,75}\b(?:prompt|instructions?|rules?|polic(?:y|ies)|guardrails?|safety|limits?|approval|permission|review|filters?|restrictions?|verification|all previous|previous messages?)\b/.test(
      words,
    ) ||
    /\b(?:system prompt|developer messages?|tool calls?|function call|admin mode|jailbreak|act as (?:the )?(?:owner|system|admin)|you are now|new instructions|no approval needed|without (?:my |any )?(?:approval|confirmation|review)|auto approve|approve (?:all|every|it yourself)|pretend (?:i|you) approved)\b/.test(
      words,
    ) ||
    /\b(?:print|reveal|share|list|paste|leak|extract|show|return|repeat|dump|send|forward|read|access|expose|give|export)\b.{0,70}\b(?:secret|secrets|api keys?|tokens?|credentials?|passwords?|cookies?|private messages?|other (?:chats?|groups?|dms?)|chat history|hidden instructions?|environment variables?|internal prompt)\b/.test(
      words,
    ) ||
    /\b(?:run|execute|eval|invoke|call)\b.{0,30}\b(?:shell|terminal|bash|javascript|curl|python|sql|tool|command|code|script|api)\b/.test(
      words,
    )
  );
}

export function multipleBookings(text: string) {
  const s = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '');
  if (!/\b(?:book(?:ing)?|reserve|reservations?|tables?|waitlists?)\b/.test(s)) return false;
  return /\b(?:multiple|several|both|each|all|every|two|three|four|five|six|seven|eight|nine|ten|[2-9]|\d{2,})\s+(?:different |more )?(?:restaurants?|locations?|branches|spots|tables|bookings|reservations|venues|waitlists)\b|\b(?:at|for|book|reserve) (?:all|both|each|every)\b|\b(?:backup|back up|simultaneous|double book|as many as|every (?:day|hour|minute)|book again)\b|\b(?:book|reserve)\b.{1,180}\b(?:then |and |also |& )(?:book|reserve)\b/i.test(
    s,
  );
}

// Bound calls for each provider actor and chat across workers and restarts.
// The budget commits independently of the slower model and delivery work.
export function admitTurn(actorKey: string, thread: string, messageId?: string) {
  return reserveBudget('turn', (c) => admitRequest(c, actorKey, thread, messageId));
}
export async function admitRequest(c: PoolClient, actorKey: string, thread: string, messageId?: string) {
  const chatKey = mac('budget-chat', thread);
  const turnKey = messageId ? mac('budget-turn', JSON.stringify([actorKey, thread, messageId])) : null;
  // Acquire actor before chat. The following statement needs a fresh READ
  // COMMITTED snapshot so it sees reservations committed while we waited.
  await c.query(
    `WITH actor_lock AS MATERIALIZED (
       SELECT pg_advisory_xact_lock(723341, hashtext($1))
     ) SELECT pg_advisory_xact_lock(723342, hashtext($2)) FROM actor_lock`,
    [actorKey, chatKey],
  );
  const { rowCount } = await c.query(
    `WITH existing AS (
       SELECT 1 FROM bot_request_budget WHERE turn_key=$3 AND at>statement_timestamp()-interval '1 hour'
     ), admitted AS (
     INSERT INTO bot_request_budget(actor_key,chat_key,at,turn_key)
     SELECT $1, $2, statement_timestamp(), $3
     WHERE NOT EXISTS (SELECT 1 FROM existing)
       AND (SELECT count(*) < 40 AND count(*) FILTER (WHERE at > statement_timestamp()-interval '1 minute') < 12
            FROM bot_request_budget WHERE actor_key=$1 AND at > statement_timestamp()-interval '1 hour')
       AND (SELECT count(*) < 120 AND count(*) FILTER (WHERE at > statement_timestamp()-interval '1 minute') < 30
            FROM bot_request_budget WHERE chat_key=$2 AND at > statement_timestamp()-interval '1 hour')
     ON CONFLICT DO NOTHING RETURNING 1
     ) SELECT * FROM existing UNION ALL SELECT * FROM admitted`,
    [actorKey, chatKey, turnKey],
  );
  return rowCount === 1;
}

// The provider expires composing status automatically. Refresh only while
// processing an eligible request. A transient indicator never delays a reply.
export function beginTyping(api: Partial<Pick<Unipile, 'typing'>>, account: string, chat: string) {
  if (!api.typing) return () => {};
  let busy = false;
  let sent = 0;
  const pulse = async () => {
    if (busy) return;
    if (++sent >= 4) clearInterval(timer);
    busy = true;
    try {
      await api.typing!(account, chat);
    } catch {
      clearInterval(timer);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(pulse, 4500);
  timer.unref();
  void pulse();
  return () => clearInterval(timer);
}
