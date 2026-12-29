import { z } from 'zod';
import { mac, origin, token, seal, open } from '../../../server/config';
import {
  calendarAvailable,
  startLink,
  finishLink,
  disconnectLink,
  type Attempt,
} from '../../../server/personal-calendar';
import { hasReceiptOffer, releaseReceipt, deliverConfirmation } from '../../../server/booking-receipts';
import { forgetWaitlistBrowser, transaction } from '../../../server/db';
import {
  browserCode,
  readPreferences,
  savePreferences,
  setupEnabled,
  verifiedReceiptEmail,
  type Preferences,
} from '../../../server/personal-setup';
import { receiptEmailAvailable, sendReceiptCode } from '../../../server/receipt-email';
import {
  beginReceiptCode,
  consumeReceiptCode,
  deliveredReceiptCode,
  pendingReceiptCode,
} from '../../../server/receipt-email-optin';
import { validFormValue } from '../../../server/request-form';
import type { PoolClient } from 'pg';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const secret = z.string().regex(/^[\w-]{43}$/);
const receiptFields = { tag: secret, email: z.email().max(254) };
const commands = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('begin'), token: secret }),
  z.strictObject({ action: z.literal('status'), tag: secret.optional() }),
  z.strictObject({ action: z.literal('saveReceiptEmail'), ...receiptFields }),
  z.strictObject({ action: z.literal('sendReceiptCode'), ...receiptFields }),
  z.strictObject({
    action: z.literal('verifyReceiptCode'),
    ...receiptFields,
    code: z.string().regex(/^\d{6}$/),
  }),
  z.strictObject({ action: z.literal('disableReceipts'), tag: secret }),
  z.strictObject({
    action: z.literal('save'),
    tag: secret,
    name: z.string().trim().max(70),
    email: z.string().trim().max(254).optional(),
    area: z.string().trim().max(60),
    phone: z.string().trim().max(28),
    calendar: z.boolean(),
  }),
  ...(['forget', 'finish', 'connectCalendar', 'disconnectCalendar'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), tag: secret }),
  ),
]);
const cookieName = '__Host-hugo-setup';
const expired = { state: 'expired' };
const invalid = { error: 'Check your details and try again.' };
const unavailable = { error: 'I couldn’t reach that service. Try again in a moment.' };
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
function send(data: object, status = 200, cookie?: string) {
  const res = Response.json(data, { status, headers });
  if (cookie !== undefined)
    res.headers.set(
      'Set-Cookie',
      cookieName +
        '=' +
        cookie +
        '; Path=/; Max-Age=' +
        (cookie ? '1500' : '0') +
        '; Secure; HttpOnly; SameSite=Lax',
    );
  return res;
}
function browser(req: Request) {
  const id = req.headers
    .get('cookie')
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(cookieName + '='))
    ?.slice(cookieName.length + 1);
  return id && secret.safeParse(id).success ? mac('setup-session', id) : undefined;
}
const tag = (key: string) => mac('setup-tab', key);
async function begin(raw: string) {
  const id = token(),
    key = mac('setup-session', id);
  const ok = await transaction(async (c) => {
    const linked = (
      await c.query(
        `UPDATE bot_setup_sessions s SET invite_key=NULL,browser_key=$1
 FROM threads t WHERE s.invite_key=$2 AND s.expires_at>clock_timestamp() AND s.chat_id=t.id AND
 NOT t.stopped AND NOT t.muted AND t.bot_approved AND NOT t.is_group AND t.id LIKE 'meta:%'`,
        [key, mac('setup-link', raw)],
      )
    ).rowCount;
    return linked ? await pairing(c, key, id) : send(expired);
  });
  return ok;
}
async function pairing(c: PoolClient, key: string, id?: string) {
  return send(
    {
      state: 'pending',
      code: browserCode(key),
      tag: tag(key),
      receiptPending: (await hasReceiptOffer(c, key)) || undefined,
    },
    200,
    id,
  );
}
type Session = { chat_id: string; actor_key: string; verified: boolean; link_attempt: Buffer | null };
async function session(c: PoolClient, key: string): Promise<Session | undefined> {
  return (
    await c.query<Session>(
      `SELECT s.chat_id,actor_key,verified,link_attempt FROM bot_setup_sessions s JOIN threads t ON t.id=s.chat_id
 WHERE s.browser_key=$1 AND s.expires_at>clock_timestamp() AND attempts<5 AND NOT t.muted AND NOT t.stopped AND
 t.selected AND t.bot_approved AND NOT t.is_group AND t.id LIKE 'meta:%' FOR UPDATE OF s`,
      [key],
    )
  ).rows[0];
}
async function ready(c: PoolClient, key: string, p?: Preferences) {
  const available = receiptEmailAvailable();
  const receipts = verifiedReceiptEmail(p)
    ? 'enabled'
    : available && p?.email && (await pendingReceiptCode(c, key, p))
      ? 'pending'
      : 'off';
  return send({
    state: 'ready',
    tag: tag(key),
    name: p?.name ?? '',
    email: p?.email ?? '',
    area: p?.area ?? '',
    phone: p?.phone ?? '',
    calendar: !!p?.calendar,
    calendarConnected: !!p?.connection,
    calendarAvailable: calendarAvailable(),
    receiptPending: (available && receipts !== 'enabled' && (await hasReceiptOffer(c, key))) || undefined,
    receiptEmailAvailable: available,
    receipts,
  });
}
async function readBody(req: Request) {
  if (!req.body || Number(req.headers.get('content-length')) > 2048) return;
  const r = req.body.getReader(),
    chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      if ((size += value.length) > 2048) {
        await r.cancel();
        return;
      }
      chunks.push(Buffer.from(value));
    }
    return commands.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).data;
  } catch {
    return;
  }
}

// Lock only the setup row to reserve a change. Never keep a transaction
// open during OAuth. Re-check the browser and the reservation on return.
async function withProfile<T>(key: string, fn: (c: PoolClient, s: Session, p?: Preferences) => Promise<T>) {
  return transaction(async (c) => {
    const s = await session(c, key);
    if (!s?.verified) return;
    return fn(c, s, await readPreferences(c, s.actor_key));
  });
}
async function requestReceiptCode(key: string, email: string) {
  if (!receiptEmailAvailable()) return send(unavailable, 503);
  const reservation = await withProfile(key, async (c, s, p) => {
    if (!p || p.email !== email || verifiedReceiptEmail(p)) return 'changed';
    return (await beginReceiptCode(c, s.actor_key, key, p)) ?? 'limited';
  });
  if (!reservation) return send(expired);
  if (reservation === 'changed') return send(invalid, 409);
  if (reservation === 'limited') return send({ error: 'Please wait before requesting another code.' }, 429);
  // The sole permitted recipient is the verified session's saved address.
  // The provider receives a challenge only. No booking details go to it yet.
  if (!(await sendReceiptCode(email, reservation.code)))
    return send({ error: 'I couldn’t send a code. Check your email address and try again later.' }, 503);
  return (
    (await withProfile(key, async (c, _s, p) => {
      if (!p || p.email !== email || !(await deliveredReceiptCode(c, key, p, reservation)))
        return send(invalid, 409);
      return ready(c, key, p);
    })) ?? send(expired)
  );
}
async function connect(key: string) {
  if (!calendarAvailable()) return send(unavailable, 503);
  const marker = seal('calendar:' + key, { started: Date.now(), nonce: token() });
  const reserved = await withProfile(key, async (c, s, p) => {
    if (p?.connection) return 'connected';
    if (
      s.link_attempt &&
      Date.now() - open<{ started: number }>('calendar:' + key, s.link_attempt).started < 15000
    )
      return 'busy';
    await c.query('UPDATE bot_setup_sessions SET link_attempt=$1 WHERE browser_key=$2', [marker, key]);
    return 'ok';
  });
  if (!reserved) return send(expired);
  if (reserved !== 'ok') return send(invalid, reserved === 'busy' ? 429 : 409);
  const { url, attempt } = await startLink();
  const stored = await withProfile(key, async (c, s, p) => {
    if (p?.connection || !s.link_attempt?.equals(marker)) return false;
    await c.query('UPDATE bot_setup_sessions SET link_attempt=$1 WHERE browser_key=$2', [
      seal('calendar:' + key, { started: Date.now(), attempt }),
      key,
    ]);
    return true;
  });
  return stored ? send({ url }) : send(expired);
}
async function complete(key: string, q: URLSearchParams) {
  const previous = await withProfile(key, async (_c, s, p) => (p?.connection ? null : s.link_attempt));
  if (!previous) return false;
  const { attempt } = open<{ attempt?: Attempt }>('calendar:' + key, previous);
  if (!attempt || !(await finishLink(attempt, q))) return false;
  return withProfile(key, async (c, s, p) => {
    if (p?.connection || !previous.equals(s.link_attempt ?? Buffer.alloc(0)) || attempt.expires <= Date.now())
      return false;
    await savePreferences(c, s.actor_key, {
      ...p,
      calendar: false,
      connection: { ownerKey: attempt.ownerKey, id: attempt.id },
    });
    await c.query('UPDATE bot_setup_sessions SET link_attempt=NULL WHERE browser_key=$1', [key]);
    return true;
  });
}
export async function GET(req: Request) {
  let status = 'failed';
  try {
    const key = browser(req),
      url = new URL(req.url);
    if (key && setupEnabled() && url.origin === origin() && (await complete(key, url.searchParams)))
      status = 'connected';
  } catch {
    /* Never echo OAuth credentials or provider errors. */
  }
  return new Response(null, {
    status: 303,
    headers: { ...headers, Location: '/connect?calendar=' + status },
  });
}
async function remove(key: string, forget: boolean) {
  const prior = await withProfile(key, async (_c, _s, p) => ({ connection: p?.connection }));
  if (!prior) return send(expired);
  if (prior.connection) await disconnectLink(prior.connection);
  return (
    (await withProfile(key, async (c, s, p) => {
      if (p?.connection?.id !== prior.connection?.id) return send(invalid, 409);
      if (forget) {
        await forgetWaitlistBrowser(c, s.chat_id);
        await c.query('DELETE FROM bot_customer_profiles WHERE actor_key=$1', [s.actor_key]);
        await c.query('DELETE FROM bot_setup_sessions WHERE actor_key=$1', [s.actor_key]);
        return send({ state: 'forgotten' }, 200, '');
      }
      await c.query('UPDATE bot_setup_sessions SET link_attempt=NULL WHERE browser_key=$1', [key]);
      return ready(
        c,
        key,
        p
          ? await savePreferences(c, s.actor_key, { ...p, connection: undefined, calendar: false })
          : undefined,
      );
    })) ?? send(expired)
  );
}
export async function POST(req: Request) {
  if (!setupEnabled()) return send(unavailable, 503);
  if (
    req.headers.get('origin') !== origin() ||
    new URL(req.url).origin !== origin() ||
    !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type') ?? '') ||
    (req.headers.has('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin')
  )
    return send(invalid, 403);
  const body = await readBody(req);
  if (!body) return send(invalid, 400);
  try {
    if (body.action === 'begin') return await begin(body.token);
    const key = browser(req);
    if (!key || (body.tag && body.tag !== tag(key))) return send(expired);
    if (body.action === 'sendReceiptCode') return await requestReceiptCode(key, body.email);
    if (body.action === 'connectCalendar') {
      if (/Instagram|FBAN|FBAV/i.test(req.headers.get('user-agent') ?? ''))
        return send({ error: 'Open setup in Safari or Chrome to link Google Calendar.' }, 400);
      return await connect(key);
    }
    if (body.action === 'forget' || body.action === 'disconnectCalendar')
      return await remove(key, body.action === 'forget');
    let receiptId: string | undefined;
    const result = await transaction(async (c) => {
      const s = await session(c, key);
      if (!s) return send(expired);
      if (body.action === 'finish') {
        await c.query('DELETE FROM bot_setup_sessions WHERE browser_key=$1', [key]);
        return send(expired, 200, '');
      }
      if (!s.verified) return body.action === 'status' ? await pairing(c, key) : send(invalid, 403);
      const actor = s.actor_key;
      const profile = await readPreferences(c, actor);
      if (body.action === 'status') return ready(c, key, profile);
      if (body.action === 'saveReceiptEmail') {
        if (!receiptEmailAvailable() || !validFormValue('email', body.email)) return send(invalid, 400);
        if (profile?.email === body.email) return ready(c, key, profile);
        return ready(
          c,
          key,
          await savePreferences(c, actor, { ...profile, email: body.email, emailReceiptOptIn: undefined }),
        );
      }
      if (body.action === 'disableReceipts') {
        await c.query('UPDATE bot_setup_sessions SET receipt_id=NULL WHERE browser_key=$1', [key]);
        await c.query(
          'UPDATE threads SET receipt_setup_offered=true WHERE id=(SELECT chat_id FROM bot_setup_sessions WHERE browser_key=$1)',
          [key],
        );
        if (!profile) return ready(c, key);
        return ready(c, key, await savePreferences(c, actor, { ...profile, emailReceiptOptIn: undefined }));
      }
      if (body.action === 'verifyReceiptCode') {
        if (
          !receiptEmailAvailable() ||
          !profile ||
          profile.email !== body.email ||
          !(await consumeReceiptCode(c, key, profile, body.code))
        )
          return send({ error: 'That code didn’t work. Check your email or request a new code.' }, 400);
        const updated = await savePreferences(c, actor, {
          ...profile,
          emailReceiptOptIn: { address: body.email, verifiedAt: new Date().toISOString() },
        });
        receiptId = await releaseReceipt(c, key, actor);
        return ready(c, key, updated);
      }
      if (body.action !== 'save') return send(unavailable, 503);
      // A tab opened before email was supported may still be in use. Only
      // an explicitly emptied field should remove a saved address.
      const { name, area, calendar, email = profile?.email } = body;
      // Contact cards can use thin spaces, full stops and nonbreaking hyphens.
      const phone = body.phone.replace(/[.\p{Zs}\u2010\u2011]/gu, ' ');
      const digits = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
      if (
        (name && !validFormValue('name', name)) ||
        (email && !validFormValue('email', email)) ||
        (area && !/^[\p{L}][\p{L}\p{M} .,\u2019'-]{0,59}$/u.test(area)) ||
        (phone &&
          (!validFormValue('phone', phone) ||
            !/^\d{10}$/.test(digits) ||
            (phone.startsWith('+') && !phone.startsWith('+1')))) ||
        (calendar && !profile?.connection)
      )
        return send(invalid, 400);
      return ready(
        c,
        key,
        await savePreferences(c, actor, {
          name: name || undefined,
          email: email || undefined,
          emailReceiptOptIn: email === profile?.email ? profile?.emailReceiptOptIn : undefined,
          area: area || undefined,
          phone: phone ? '+1' + digits : undefined,
          calendar,
          connection: profile?.connection,
        }),
      );
    });
    // Commit verification and the one-shot email claim before network I/O.
    // The existing recovery worker can complete a pending job after a restart.
    if (receiptId) await deliverConfirmation(receiptId);
    return result;
  } catch {
    return send(unavailable, 503);
  }
}
