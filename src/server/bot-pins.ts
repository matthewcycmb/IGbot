import { createHash } from 'node:crypto';
import type { Message } from '../planner';
import { ProviderError, type RemoteMessage, type Unipile } from '../provider';
import type { Thread } from './db';

export type PinAction = {
  messageId: string;
  requestId: string;
  pinned: boolean;
  proof: string;
};

const pinWords =
  /^(?:(?:hey|pls|please)[,\s]+)?(?:(?:can|could|would)\s+(?:you|u)\s+)?\/?(unpin|pin)(?:\s+(?:it|this|that)(?:\s+(?:important\s+)?(?:message|msg|one))?)?(?:\s+for\s+(?:us|everyone|the group))?(?:[,\s]+(?:pls|plz|please|thanks|thx))?[?!.\s]*$/i;
const missing = 'i can’t see that message anymore. can you reply to a recent one?';
const day = 24 * 60 * 60 * 1000;

// The sealed delivery carries no second copy of either message. If Instagram
// changes or removes either side of the quote, the original instruction expires.
function proof(request: Message, target: Message) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.id,
        request.voiceKey ?? request.text,
        target.id,
        target.voiceKey ?? target.text,
      ]),
    )
    .digest('hex');
}

// Only a direct request can issue a write. IDs come from the provider's quote,
// never from user text, model output, an inferred topic, or a message index.
export function pinRequest(
  text: string,
  latest: Message,
  history: Message[],
): { text: string; pin?: PinAction } | undefined {
  const verb = pinWords.exec(text.trim())?.[1].toLowerCase();
  if (!verb || latest.senderId === 'owner') return;
  if (!latest.replyTo) return { text: `reply to the message you want me to ${verb} and say “${verb} this”` };
  const target = history.slice(-20).find((m) => m.id === latest.replyTo);
  if (!target || target.id === latest.id) return { text: missing };
  const age = Date.parse(latest.at) - Date.parse(target.at);
  if (!(age >= 0 && age < day)) return { text: missing };
  return {
    text: 'checking that message…',
    pin: {
      messageId: target.id,
      requestId: latest.id,
      pinned: verb === 'pin',
      proof: proof(latest, target),
    },
  };
}

// Called by the delivery worker after its account, approval and cancellation
// checks. The existing send reservation also guards this single provider write.
export async function executePin(
  api: Partial<Pick<Unipile, 'pinMessage'>>,
  accountId: string,
  thread: Pick<Thread, 'id' | 'selected' | 'is_group' | 'bot_approved' | 'muted' | 'stopped' | 'started_at'>,
  pin: PinAction,
  recent: RemoteMessage[],
): Promise<string> {
  const verb = pin.pinned ? 'pin' : 'unpin';
  if (!thread.is_group || !thread.bot_approved || !thread.selected || thread.muted || thread.stopped)
    return 'this group is off right now';
  const since = Math.max(thread.started_at.getTime(), Date.now() - day);
  const messages = recent.filter((m) => m.chatId === thread.id && Date.parse(m.at) >= since);
  const request = messages.find((m) => m.id === pin.requestId);
  const target = messages.find((m) => m.id === pin.messageId);
  if (
    !target ||
    !request ||
    request.self ||
    request.replyTo !== target.id ||
    proof(request, target) !== pin.proof
  )
    return missing;
  if (!api.pinMessage) return 'i can’t change pins here right now';
  try {
    await api.pinMessage(accountId, thread.id, pin.messageId, pin.pinned);
    return pin.pinned ? 'pinned 📌' : 'unpinned 👍';
  } catch (error) {
    if (error instanceof ProviderError && (error.status === 403 || error.status === 501))
      return `instagram won’t let me ${verb} that here`;
    return `couldn’t confirm the ${verb}. check the chat before trying again`;
  }
}
