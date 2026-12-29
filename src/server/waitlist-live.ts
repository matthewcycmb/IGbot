import type { PoolClient } from 'pg';
import { equal, mac, open, origin, seal, token } from './config';
import { transaction } from './db';
import { metaRecipient } from './meta-routing';
import { currentWaitlist, type Transfer } from './snappy-transfer';
import { openSnappyLive, snappyLiveAvailable } from './web-agent-live';
import { setupEnabled } from './personal-setup';
import { reserveBrowserJobs } from './computer-use';
import { deliverConfirmation, queueConfirmation } from './booking-receipts';

type Proof = { key: string; digits?: string; remember?: boolean };
const deviceCookie = '__Host-hugo-waitlist';
const duration = 30 * 86400;
const validKey = /^[\w-]{43}$/;

// A verified private setup session is already paired to its Instagram sender.
// Never turn an unverified setup invitation into proof of browser ownership.
function cookie(header: string, name: string) {
  const values = header
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : '';
}

async function paired(c: PoolClient, cookies: string, binding: string, actor: string, chat: string) {
  const device = cookie(cookies, deviceCookie);
  if (validKey.test(device)) {
    const key = mac('waitlist-device', chat);
    const row = (
      await c.query<{ payload: Buffer }>(
        'SELECT payload FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp()',
        [key],
      )
    ).rows[0];
    if (
      row &&
      equal(open<string>('waitlist-device:' + key, row.payload), mac('waitlist-pair', binding + device))
    )
      return true;
  }
  const setup = cookie(cookies, '__Host-hugo-setup');
  if (!setupEnabled() || !validKey.test(setup)) return false;
  return !!(
    await c.query(
      `SELECT 1 FROM bot_setup_sessions WHERE actor_key=$1 AND chat_id=$2 AND browser_key=$3
       AND verified AND attempts<5 AND expires_at>clock_timestamp()`,
      [actor, chat, mac('setup-session', setup)],
    )
  ).rowCount;
}

// One remembered device per private chat. An opaque cookie plus a separate
// revocable record allows Forget or STOP to withdraw trust on another device.
async function remember(c: PoolClient, chat: string, binding: string) {
  const ticket = token();
  const key = mac('waitlist-device', chat);
  await c.query(
    "INSERT INTO bot_live_handoffs(token_key,payload,expires_at) VALUES ($1,$2,clock_timestamp()+interval '30 days') " +
      'ON CONFLICT(token_key) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at',
    [key, seal('waitlist-device:' + key, mac('waitlist-pair', binding + ticket))],
  );
  return deviceCookie + '=' + ticket + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + duration;
}

async function permission(c: PoolClient, data: Transfer) {
  if (!data.live || !snappyLiveAvailable() || data.live.project !== process.env.BROWSERBASE_PROJECT_ID)
    return;
  const active = await currentWaitlist(c, data);
  if (!active) return;
  const { id } = await metaRecipient(c, active.owner, {
    id: data.chat,
    is_group: false,
    started_at: active.since,
    direct_peer: data.peer,
    meta_recipient: active.owner.recipient,
  });
  return { ...active, id, actor: mac('reservation-actor', id) };
}

async function claim(input: Proof, cookies: string) {
  const key = mac('waitlist-link', input.key);
  return transaction(async (c) => {
    const row = (
      await c.query<{ payload: Buffer; expires_at: Date }>(
        'SELECT payload,expires_at FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp() FOR UPDATE',
        [key],
      )
    ).rows[0];
    if (!row) return;
    const data = open<Transfer>('waitlist:' + key, row.payload);
    const live = data.live;
    if (!live) return;
    const auth = await permission(c, data);
    if (!auth) return;
    const { branch, actor, owner, since } = auth;
    const suffix = open<string>('waitlist-suffix:' + input.key, Buffer.from(live.suffix, 'base64url'));
    if (!/^\d{4}$/.test(suffix) || !equal(data.proof, mac('waitlist-mobile', key + suffix))) return;
    const phone = data.prefix + suffix;
    // Trust one browser for this account, conversation and phone only. A
    // changed number, restarted thread or changed Meta binding needs new proof.
    const binding = mac(
      'waitlist-browser',
      JSON.stringify([
        origin(),
        data.chat,
        actor,
        phone,
        since,
        owner.meta_dm_key,
        owner.meta_dm_since,
        owner.bot_direct_since,
      ]),
    );
    if (input.digits === undefined && !(await paired(c, cookies, binding, actor, data.chat)))
      return { state: 'verify' as const };
    // Native and Live View share one consumption point. Consume a validly
    // shaped attempt even if the four digits are wrong.
    const removed = await c.query(
      'DELETE FROM bot_live_handoffs WHERE token_key=$1 AND expires_at>clock_timestamp()',
      [key],
    );
    if (removed.rowCount !== 1 || (input.digits !== undefined && !equal(input.digits, suffix))) return;
    return {
      state: 'claimed' as const,
      data,
      actor,
      branch,
      phone,
      fingerprint: live.fingerprint,
      expires: row.expires_at,
      cookie: input.remember && input.digits ? await remember(c, data.chat, binding) : undefined,
    };
  });
}

type After = (task: () => Promise<void>) => void;
export async function startWaitlist(
  input: Proof,
  cookies: string,
  after: After,
  launch: typeof openSnappyLive = openSnappyLive,
) {
  if (!validKey.test(input.key) || (input.digits !== undefined && !/^\d{4}$/.test(input.digits))) return;
  const claimResult = await claim(input, cookies);
  if (!claimResult) return;
  if (claimResult.state === 'verify') return { body: { state: 'verify' as const }, cookie: undefined };
  const { data, actor, branch, phone, fingerprint, expires } = claimResult;
  const current = () => transaction(async (c) => (await permission(c, data))?.actor === actor);
  // This callback only runs on the matching receipt from the customer's own
  // submission. A frame load, a click, a timeout or leaving Live View is not a receipt.
  let exposed = false;
  const confirmed = async () => {
    if (!exposed) return;
    const id = await transaction(async (c) => {
      const auth = await permission(c, data);
      if (!auth || auth.actor !== actor) return;
      return queueConfirmation(c, data.chat, auth.id, data.source, {
        kind: 'snappy',
        storeId: branch[2],
        partySize: data.party,
        practice: false,
        confirmedAt: new Date().toISOString(),
      });
    });
    if (id) await deliverConfirmation(id);
  };
  const site = { branch: branch[0], party: data.party };
  // Do not hold a transaction or pool connection while opening a cloud browser.
  if (await reserveBrowserJobs({ id: data.chat }, actor, 1)) {
    const session = await launch(
      { url: data.url, street: branch[1], fingerprint, phone, name: data.name, party: String(data.party) },
      current,
      confirmed,
      after,
    );
    if (session) {
      exposed = true;
      return {
        body: {
          state: 'ready' as const,
          ...site,
          frame: session.frame,
          remainingMs: session.remainingMs,
          handle: session.handle,
        },
        cookie: claimResult.cookie,
      };
    }
  }
  // Admission failure or a failed preflight has no exposed session. Allow
  // the original phone-based prefill until the same deadline, never another launch.
  const nativeKey = await transaction(async (c) => {
    if (!(await permission(c, data))) return;
    const raw = token(),
      key = mac('waitlist-link', raw);
    const native: Transfer = {
      ...data,
      live: undefined,
      proof: mac('waitlist-mobile', key + phone.slice(-4)),
    };
    const result = await c.query(
      'INSERT INTO bot_live_handoffs(token_key,payload,expires_at) SELECT $1,$2,$3::timestamptz WHERE $3::timestamptz>clock_timestamp()',
      [key, seal('waitlist:' + key, native), expires],
    );
    return result.rowCount === 1 ? raw : undefined;
  });
  if (nativeKey)
    return { body: { state: 'fallback' as const, ...site, url: data.url, nativeKey }, cookie: undefined };
}
