import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export type MetaEvent = {
  eventId: string;
  accountId: string;
  senderId: string;
  id: string;
  at: string;
  text: string;
  kind: 'new' | 'edit' | 'delete' | 'reaction';
  replyTo?: string;
  removed?: boolean;
};

// Verify the exact bytes received. Even decoding and re-encoding JSON first
// can change the payload on which Meta calculated the signature.
export function verifyMetaSignature(body: Uint8Array, signature: string, secret: string) {
  const match = /^sha256=([a-fA-F0-9]{64})$/.exec(signature);
  if (!match || !secret) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(match[1], 'hex'));
}

// Instagram-scoped IDs routinely exceed JavaScript's safe integer range.
// Keep decimal strings intact and reject already-rounded numeric values.
const account = z.union([z.string().regex(/^[1-9]\d{0,31}$/), z.number().int().positive().transform(String)]);
const mid = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\s\x00-\x1f]+$/)
  .refine((s) => s !== '.' && s !== '..');
const flags = {
  is_group: z.literal(false).optional(),
  group: z.literal(false).optional(),
  group_id: z.null().optional(),
  thread_type: z
    .string()
    .refine((value) => !/group/i.test(value))
    .optional(),
  type: z
    .string()
    .refine((value) => !/group/i.test(value))
    .optional(),
  is_self: z.literal(false).optional(),
  is_self_reply: z.literal(false).optional(),
  is_echo: z.literal(false).optional(),
  is_replay: z.literal(false).optional(),
  admin_text: z.null().optional(),
  handoff_reason: z.null().optional(),
};
const participant = z.object({ id: account, ...flags });
const detail = z.object({
  ...flags,
  mid,
  text: z.string().max(8192).nullish(),
  is_deleted: z.boolean().optional(),
  is_unsupported: z.boolean().optional(),
  reply_to: z.object({ mid: mid.optional() }).nullish(),
  num_edit: z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,9}$/)]).optional(),
});
const event = z.object({
  ...flags,
  sender: participant,
  recipient: participant,
  timestamp: z.number().int().positive(),
  message: detail.optional(),
  message_edit: detail.optional(),
  reaction: z
    .object({
      ...flags,
      mid,
      action: z.enum(['react', 'unreact']),
      reaction: z.string().optional(),
      emoji: z.string().trim().min(1).max(64).optional(),
    })
    .optional(),
});
const envelope = z.object({ ...flags, object: z.literal('instagram'), entry: z.array(z.unknown()) });
const entry = z.object({ ...flags, id: account, messaging: z.array(z.unknown()) });

function eventKey(accountId: string, senderId: string, ...parts: unknown[]) {
  return (
    'meta:' +
    createHash('sha256')
      .update(JSON.stringify([accountId, senderId, ...parts]))
      .digest('base64url')
  );
}

export const metaMessageKey = (accountId: string, senderId: string, mid: string) =>
  eventKey(accountId, senderId, 'new', mid);

function normalize(raw: unknown, accountId: string, now: number): MetaEvent | undefined {
  const m = event.safeParse(raw).data;
  if (!m || m.recipient.id !== accountId || m.sender.id === accountId) return;
  const { message, message_edit: edit, reaction } = m;
  if ([message, edit, reaction].filter(Boolean).length !== 1) return;
  // Meta retries unacknowledged batches for up to 36 hours. Never substitute
  // receipt time for event time or refresh the DM window on redelivery.
  const timestamp = m.timestamp;
  if (timestamp > now + 60_000 || timestamp < now - 36 * 3600_000) return;
  const senderId = m.sender.id;
  const at = new Date(timestamp).toISOString();
  const key = (...parts: unknown[]) => eventKey(accountId, senderId, ...parts);
  if (reaction) {
    // Unreact omits both emoji and reaction. The planner uses a removed
    // heart to withdraw only a prior reaction-based confirmation.
    const removed = reaction.action === 'unreact';
    const text = removed ? '❤️' : (reaction.emoji ?? (reaction.reaction === 'love' ? '❤️' : undefined));
    if (!text) return;
    const eventId = key('reaction', reaction.mid, timestamp, reaction.action, text);
    return {
      accountId,
      senderId,
      at,
      kind: 'reaction',
      text,
      removed,
      replyTo: reaction.mid,
      id: eventId,
      eventId,
    };
  }
  const item = message ?? edit;
  if (!item) return;
  const id = item.mid;
  if (item.is_deleted)
    return { accountId, senderId, at, id, kind: 'delete', text: '', eventId: key('delete', id) };
  const text = item.text ?? '';
  // Edits revoke previous evidence even if the replacement is unsupported.
  // Never use metadata, button payloads, quoted text or an attachment URL as
  // an instruction from the sender.
  if (edit)
    return {
      accountId,
      senderId,
      at,
      id,
      kind: 'edit',
      text,
      eventId: key('edit', id, timestamp, String(edit.num_edit ?? '')),
    };
  if (item.is_unsupported || !text.trim()) return;
  return {
    accountId,
    senderId,
    at,
    id,
    kind: 'new',
    text,
    eventId: metaMessageKey(accountId, senderId, id),
    ...(item.reply_to?.mid && { replyTo: item.reply_to.mid }),
  };
}

// Use the messaging shape only. Feed comments, standby events, receipts and
// handovers cannot start private threads. Malformed siblings never discard a
// valid opt-out elsewhere in the same authenticated batch.
export function parseMetaEvents(payload: unknown, accountId: string, now = Date.now()): MetaEvent[] {
  const events: MetaEvent[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(payload) ? payload : [payload]) {
    const batch = envelope.safeParse(raw).data;
    if (!batch) continue;
    for (const item of batch.entry) {
      const e = entry.safeParse(item).data;
      if (!e || e.id !== accountId) continue;
      for (const inbound of e.messaging) {
        const message = normalize(inbound, accountId, now);
        if (!message || seen.has(message.eventId)) continue;
        seen.add(message.eventId);
        events.push(message);
      }
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at));
}
