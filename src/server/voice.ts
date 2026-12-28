import type { RemoteMessage, Unipile } from '../provider';
import { mac, scope } from './config';
import { allowed, type Owner, type Thread } from './db';

// In groups, the spoken bot name at the start of a note is equivalent to
// a typed @mention. A casual reference later in the note remains passive.
function spokenHandle(text: string, handle: string) {
  const call =
    /^(?:(?:hey|hi|yo|ok(?:ay)?)[,\s]+)?@?(?:i\.?\s*g\.?|insta(?:gram)?)\s*bot(?=[\s,.!?:]|$)[\s,.!?:]*/i;
  return text.replace(call, '@' + handle + ' ').trim();
}

export async function readVoice(
  api: Partial<Pick<Unipile, 'voiceText'>>,
  org: Owner,
  t: Thread,
  m: RemoteMessage,
  handle: string,
  now: string,
): Promise<string | undefined> {
  const sent = Date.parse(m.at),
    age = Date.parse(now) - sent;
  if (
    !m.voice ||
    m.self ||
    org.interrupted ||
    !org.enabled_at ||
    !org.account_id ||
    scope() !== 'bot' ||
    !t.bot_approved ||
    t.stopped ||
    !allowed(org, t) ||
    m.chatId !== t.id ||
    (!t.is_group &&
      (!org.bot_direct_since ||
        sent < +org.bot_direct_since ||
        t.direct_peer !== mac('participant', JSON.stringify([m.chatId, m.senderId])))) ||
    !(sent >= Math.max(+t.started_at, +org.enabled_at) && age >= -5000 && age <= 300000)
  )
    return;
  try {
    const text = m.voice.transcript ?? (!m.voice.unavailable && (await api.voiceText?.(org.account_id, m)));
    if (!text || !text.trim() || text.length > 4096) return;
    return spokenHandle(text.trim(), handle);
  } catch {
    return;
  }
}
