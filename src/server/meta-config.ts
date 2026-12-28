import { botHandle, directMessages, mac } from './config';
import type { Owner } from './db';

export const metaWindowMs = 24 * 60 * 60 * 1000;
export const isMetaChat = (id: string) => id.startsWith('meta:');
export function metaChatId(account: string, peer: string) {
  return 'meta:' + mac('meta-chat', JSON.stringify([account, peer]));
}
export function metaMode(): 'off' | 'verify' | 'active' {
  if (!directMessages()) return 'off';
  const mode = process.env.META_DM_MODE;
  return mode === 'active' || mode === 'verify' ? mode : 'off';
}
export function metaBinding(o: Owner) {
  const {
    META_IG_ACCOUNT_ID: id,
    META_IG_APP_ID: app,
    META_APP_SECRET: secret,
    META_VERIFY_TOKEN: verify,
    META_IG_ACCESS_TOKEN: token,
  } = process.env;
  if (
    !directMessages() ||
    !['instagram', 'unified'].includes(process.env.META_LOGIN ?? 'instagram') ||
    !o.account_id ||
    !o.self_id ||
    !id ||
    !app ||
    ![id, app].every((s) => /^[1-9]\d{0,31}$/.test(s)) ||
    !secret ||
    !verify ||
    !token ||
    new Set([secret, verify, token]).size !== 3 ||
    ![secret, verify].every((s) => /^\S{32,}$/.test(s)) ||
    botHandle(o.bot_handle) !== 'hugothedog.co'
  )
    return;
  return mac(
    'meta-binding',
    JSON.stringify([o.account_id, o.self_id, app, id, process.env.META_LOGIN ?? 'instagram']),
  );
}
export function metaReady(o: Owner) {
  return (
    !!o.meta_dm_key &&
    metaMode() === 'active' &&
    o.meta_dm_key === metaBinding(o) &&
    o.meta_credential === mac('meta-credential', process.env.META_IG_ACCESS_TOKEN!) &&
    !!o.meta_checked_at &&
    +o.meta_checked_at > Date.now() - 2 * 3600000
  );
}

// An authenticated Unipile outage applies only to that transport. A fresh,
// independently authorized Meta DM remains usable. Pauses and enforcement,
// removal, identity changes and inactive accounts of unknown cause fail closed.
export function channelOwner(o: Owner, chatId: string): Owner {
  return !o.active &&
    o.unipile_offline &&
    isMetaChat(chatId) &&
    !o.all_chats &&
    !o.paused &&
    !o.enforced &&
    o.bot_direct_since &&
    o.meta_dm_since &&
    metaReady(o)
    ? { ...o, active: true, interrupted: false }
    : o;
}
