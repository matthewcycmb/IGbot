import type { PoolClient } from 'pg';
import { z } from 'zod';
import { directMessages, mac, open, origin, seal, token } from './config';
import { isMetaChat, metaMode } from './meta-config';
import { metaWelcome, setupInfo } from './meta-client';
import type { Thread } from './db';
import type { BotReply } from './group-bot';

export type Preferences = {
  name?: string;
  email?: string;
  emailReceiptOptIn?: { address: string; verifiedAt: string };
  phone?: string;
  area?: string;
  calendar?: boolean;
  revision: string;
  connection?: { ownerKey: string; id: string };
};
const receiptAddress = z.email().max(254);
// A booking contact alone never authorizes receipts. Changing the address
// requires a fresh opt-in, including after changing it back to an old one.
export function verifiedReceiptEmail(profile?: Preferences): string | undefined {
  const grant = profile?.emailReceiptOptIn;
  if (
    grant &&
    grant.address === profile?.email &&
    receiptAddress.safeParse(grant.address).success &&
    z.iso.datetime().safeParse(grant.verifiedAt).success &&
    Date.parse(grant.verifiedAt) <= Date.now()
  )
    return grant.address;
}
export function setupEnabled() {
  return (
    process.env.HUGO_PERSONAL_SETUP === '1' &&
    directMessages() &&
    metaMode() === 'active' &&
    /^https:\/\/[a-z0-9.-]+$/i.test(origin())
  );
}
export async function readPreferences(
  c: Pick<PoolClient, 'query'>,
  actor: string,
): Promise<Preferences | undefined> {
  if (process.env.HUGO_PERSONAL_SETUP !== '1') return;
  const { rows } = await c.query('SELECT preferences FROM bot_customer_profiles WHERE actor_key=$1', [actor]);
  if (rows[0]) return open<Preferences>('personal:' + actor, rows[0].preferences);
}
export async function savePreferences(c: PoolClient, actor: string, value: Omit<Preferences, 'revision'>) {
  const profile = { ...value, revision: token() };
  if (profile.emailReceiptOptIn?.address !== profile.email) delete profile.emailReceiptOptIn;
  await c.query(
    `INSERT INTO bot_customer_profiles(actor_key,preferences) VALUES($1,$2)
    ON CONFLICT(actor_key) DO UPDATE SET preferences=excluded.preferences,updated_at=now()`,
    [actor, seal('personal:' + actor, profile)],
  );
  return profile;
}
export function browserCode(browserKey: string) {
  const bytes = Buffer.from(mac('setup-code', browserKey), 'base64url');
  return String(bytes.readUIntBE(0, 6) % 1000000).padStart(6, '0');
}
// Recognize a request for the feature without requiring a magic phrase.
const wantsReceipts =
  /^(?:(?:hey )?hugo[, ]+)?(?:(?:can|could|would) (?:you|u) )?(?:email (?:me )?(?:my )?(?:booking )?receipts|send (?:me )?(?:my )?(?:booking )?receipts (?:by|via|to my) email|(?:enable|turn on|set up) (?:automatic )?email receipts)(?: automatically)?(?: please)?$/i;

const getStarted = /^(?:how (?:do|can) i get started|let[’']?s get started)(?: with (?:you|hugo))?$/i;
export function isSetupRequest(text: string) {
  const command = text
    .trim()
    .replace(/[.!?]+$/, '')
    .trim();
  return (
    wantsReceipts.test(command) ||
    getStarted.test(command) ||
    /^(?:set\s*up(?: hugo)?|(?:hugo )?setup link|connect (?:my )?(?:apps|calendar|google calendar)|(?:manage|update|edit|change) (?:my )?(?:profile|settings|booking details|contact details))$/i.test(
      command,
    )
  );
}
export async function setupTurn(
  c: PoolClient,
  t: Thread,
  actor: string,
  text: string,
  admit: () => Promise<boolean>,
): Promise<Omit<BotReply, 'quoteId'> | undefined> {
  const command = text
    .trim()
    .replace(/[.!?]+$/, '')
    .trim();
  const code = /^link\s+(\d{6})$/i.exec(command);
  const explicit = isSetupRequest(command);
  const greeting = /^(?:(?:hey+|hi+|hello|yo+|sup|start|hi there|hey there)[, !]*)?(?:hugo|👋)?$/i.test(
    command,
  );
  if (!explicit && !code && !greeting && !/^maybe later$/i.test(command)) return;
  if (!setupEnabled() || !isMetaChat(t.id) || t.is_group || !t.bot_approved || t.muted || t.stopped) {
    return;
  }
  if (code) {
    if (!(await admit())) return;
    // Only the sender of the original private conversation can redeem the challenge.
    const key = (
      await c.query(
        `SELECT browser_key FROM bot_setup_sessions WHERE actor_key=$1 AND chat_id=$2 AND
        browser_key IS NOT NULL AND NOT verified AND attempts<5 AND expires_at>clock_timestamp() FOR UPDATE`,
        [actor, t.id],
      )
    ).rows[0]?.browser_key;
    if (key && browserCode(key) === code[1]) {
      await c.query(
        "UPDATE bot_setup_sessions SET verified=true,expires_at=now()+interval '15 minutes' WHERE actor_key=$1",
        [actor],
      );
      return { omitQuote: true, text: 'You’re verified 🐶 Go back to the setup page to finish.' };
    }
    if (key) await c.query('UPDATE bot_setup_sessions SET attempts=attempts+1 WHERE actor_key=$1', [actor]);
    return {
      omitQuote: true,
      text: 'That code didn’t work. Check your setup page or say “setup link” for a new one.',
    };
  }
  if (/^maybe later$/i.test(command)) {
    const {
      rows: [dismissed],
    } = await c.query(
      `DELETE FROM bot_setup_sessions WHERE actor_key=$1 AND chat_id=$2 AND NOT verified
       AND expires_at>now() RETURNING receipt_id`,
      [actor, t.id],
    );
    if (dismissed?.receipt_id) {
      await c.query('UPDATE threads SET receipt_setup_offered=true WHERE id=$1', [t.id]);
      await c.query('UPDATE bot_booking_receipts SET invite_pending=false WHERE id=$1 AND chat_id=$2', [
        dismissed.receipt_id,
        t.id,
      ]);
    }
    if (dismissed) return { text: 'All good. You can say “set up Hugo” anytime.' };
    return;
  }
  if (!explicit && t.setup_offered) return;
  if (!(await admit())) return;
  const setupToken = await createSetupInvite(c, t.id, actor);
  return {
    text: explicit ? setupInfo : metaWelcome,
    setupToken,
    plainSetupLink: /link$/i.test(command) || wantsReceipts.test(command) || getStarted.test(command),
    omitQuote: true,
  };
}

// A link is a single-use invitation. It cannot read a profile until the
// original sender pairs this browser in their private conversation.
export async function createSetupInvite(c: PoolClient, chat: string, actor: string, receiptId?: string) {
  const setupToken = token();
  await c.query('UPDATE threads SET setup_offered=true WHERE id=$1', [chat]);
  await c.query(
    `INSERT INTO bot_setup_sessions AS old(actor_key,chat_id,invite_key,expires_at,receipt_id)
     VALUES ($1,$2,$3,clock_timestamp()+interval '10 minutes',$4)
     ON CONFLICT(actor_key) DO UPDATE SET
      chat_id=excluded.chat_id,invite_key=excluded.invite_key,expires_at=excluded.expires_at,
      receipt_id=coalesce(excluded.receipt_id, CASE WHEN old.chat_id=excluded.chat_id THEN old.receipt_id END),
      browser_key=NULL,verified=false,attempts=0,link_attempt=NULL`,
    [actor, chat, mac('setup-link', setupToken), receiptId ?? null],
  );
  return setupToken;
}
