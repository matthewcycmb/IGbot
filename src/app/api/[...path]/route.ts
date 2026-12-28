import { after, NextRequest, NextResponse } from 'next/server';
import { cloudActive, inCloud } from '../../../server/cloud-control';
import { chatUpdated, wakeCloud, watchInbox } from '../../../server/cloud';
import {
  verifyWebhook,
  parseEvent,
  parseChatUpdate,
  parseReadHint,
  type ProviderEvent,
} from '../../../provider';
import { Instagram } from '../../../server/instagram';
import { isInstalled, mac, equal, origin, ready, scope, token, PublicError } from '../../../server/config';
import { db, owner } from '../../../server/db';
import { callback, calendarFeed, status, control } from '../../../server/account';
import { googleCallback, googleDisconnect, googleStart } from '../../../server/google';
import { ingest } from '../../../server/inbox';
import { relayToBot } from '../../../server/relay';
import { reviewAction } from '../../../server/bot-actions';

export const runtime = 'nodejs';
export const maxDuration = 180;
function wake(event?: ProviderEvent) {
  if (inCloud())
    after(async () => {
      await Promise.all([
        wakeCloud().catch(() => console.error('Hugo queue will resume on the next scheduled check')),
        event?.kind === 'new' && !event.message.self
          ? watchInbox(event.accountId, event.eventId).catch(() => console.warn('Inbox check unavailable'))
          : undefined,
      ]);
    });
}
export const dynamic = 'force-dynamic';
const cookie = 'igbot_session';
const ttl = 60 * 60 * 24 * 30;
function signedSession(req: NextRequest) {
  const value = req.cookies.get(cookie)?.value;
  if (!isInstalled() || !value || value.split('.').length !== 3) return null;
  const [nonce, expiration, sig] = value.split('.');
  if (!sig || !Number.isSafeInteger(Number(expiration)) || Number(expiration) <= Date.now()) return null;
  const check = mac('session', nonce + '.' + expiration + '.' + process.env.PILOT_INVITE);
  return equal(check, sig) ? nonce : null;
}
const json = (body: unknown, http = 200) =>
  NextResponse.json(body, { status: http, headers: { 'Cache-Control': 'no-store' } });
async function read(req: NextRequest, limit: number) {
  if (!req.body || Number(req.headers.get('content-length')) > limit)
    throw new PublicError('Invalid payload.', 413);
  const reader = req.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new PublicError('Payload too large.', 413);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function dispatch(req: NextRequest) {
  const path = req.nextUrl.pathname.slice('/api/'.length);
  const get = req.method === 'GET';
  if (path === 'webhook' && !get) {
    const secret = process.env.UNIPILE_WEBHOOK_SECRET;
    if (!secret || !isInstalled()) return json({ ok: false }, 503);
    const raw = await read(req, 1024 * 1024);
    if (!verifyWebhook(raw, req.headers.get('unipile-signature') || '', secret))
      return json({ ok: false }, 401);
    // The public relay must recognize audio even though the organizer
    // itself only accepts text. It never downloads an attachment here.
    const relay = !!process.env.GROUP_DATABASE_URL && scope() !== 'bot';
    const parsed = parseEvent(raw, relay || scope() === 'bot');
    if (!parsed && inCloud() && scope() === 'bot') {
      const hint = parseChatUpdate(raw);
      if (hint && hint.accountId === process.env.HUGO_ACCOUNT_ID)
        after(() => chatUpdated(hint).catch(() => console.warn('Chat update check unavailable')));
      if (!hint) {
        const read = parseReadHint(raw);
        if (read && read.accountId === process.env.HUGO_ACCOUNT_ID)
          after(() =>
            watchInbox(read.accountId, read).catch(() => console.warn('Read hint check unavailable')),
          );
      }
      return json({ ok: true });
    }
    if (inCloud() && parsed) {
      if (parsed.accountId !== process.env.HUGO_ACCOUNT_ID) return json({ ok: true });
      if (!(await cloudActive())) return json({ ok: false }, 503);
    }
    if (parsed && relay && (await relayToBot(parsed, raw, req.headers.get('unipile-signature')!)))
      return json({ ok: true });
    const event =
      relay && parsed && 'message' in parsed && parsed.message.voice ? parseEvent(raw, false) : parsed;
    if (
      event &&
      (ready() || event.kind === 'removed' || event.kind === 'disconnected' || event.kind === 'interrupted')
    ) {
      await ingest(event);
      wake(event);
    }
    return json({ ok: true });
  }
  const api = process.env.UNIPILE_API_KEY ? new Instagram(process.env.UNIPILE_API_KEY) : undefined;
  const session = signedSession(req);
  const query = req.nextUrl.searchParams;
  if (scope() === 'bot' && (path.startsWith('calendar/') || path === 'google/callback'))
    return json({ error: 'Unavailable.' }, 404);
  const instagramError =
    query.has('error_type') ||
    query.has('error_title') ||
    query.has('error') ||
    (query.has('provider') && query.get('provider')?.toLowerCase() !== 'instagram');
  if (get && path === 'status') return json(await status(session, api));
  if (get && path === 'return-to-phone') {
    // Only the initiating phone can bind an account via a verified signed event.
    return NextResponse.redirect(
      origin() + (instagramError || !query.get('account_id') ? '/?link=phone-error' : '/?link=phone'),
      303,
    );
  }
  if (get && path === 'google/callback') {
    const ok =
      session &&
      ready() &&
      (await googleCallback(
        session,
        query.get('state') ?? '',
        query.has('error') ? '' : (query.get('code') ?? ''),
      ));
    return NextResponse.redirect(origin() + (ok ? '/?google=connected' : '/?google=error'), 303);
  }
  if (get && path === 'callback') {
    const ok =
      session &&
      ready() &&
      !instagramError &&
      (await callback(session, query.get('state') || '', query.get('account_id') || ''));
    return NextResponse.redirect(origin() + (ok ? '/?link=pending' : '/?link=error'), 303);
  }
  if (get && path.startsWith('calendar/') && isInstalled()) {
    const feed = await calendarFeed(path.slice(9));
    return new NextResponse(feed, {
      headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, no-store' },
    });
  }
  if (!get) {
    if (
      req.headers.get('origin') !== origin() ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      return json({ error: 'Invalid origin.' }, 403);
    const body = JSON.parse(await read(req, 4096));
    if (path === 'unlock') {
      if (
        !isInstalled() ||
        typeof body?.invite !== 'string' ||
        !equal(process.env.PILOT_INVITE!, body.invite)
      )
        return json({ error: 'Use your private pilot link to connect.' }, 403);
      // Opening the invite a second time must not strand in-flight mobile approval.
      if (session) return json({ ok: true });
      const response = json({ ok: true });
      const data = token() + '.' + (Date.now() + ttl * 1000);
      response.cookies.set(cookie, data + '.' + mac('session', data + '.' + process.env.PILOT_INVITE), {
        httpOnly: true,
        secure: origin().startsWith('https://'),
        sameSite: 'lax',
        path: '/',
        maxAge: ttl,
      });
      return response;
    }
    if (path === 'control' && session) {
      if (inCloud() && (body?.action === 'connect' || !(await cloudActive())))
        return json({ error: 'Cloud profile is locked to the dedicated account.' }, 409);
      if (body?.action === 'bot-action' && api && ready() && scope() === 'bot') {
        const result = await reviewAction(body, api);
        wake();
        return json(result);
      }
      if (scope() === 'bot' && String(body?.action).startsWith('google-'))
        return json({ error: 'Unavailable.' }, 403);
      if (body?.action === 'google-connect' && ready()) return json({ url: await googleStart(session) });
      if (body?.action === 'google-disconnect') {
        await googleDisconnect();
        return json({ ok: true });
      }
      if (body?.action === 'delete' && process.env.GOOGLE_CLIENT_ID) await googleDisconnect();
      const result = await control(body, session, api);
      wake();
      const response = json(result);
      if ('deleted' in result) response.cookies.delete(cookie);
      return response;
    }
  }
  if (get && path === 'chats' && session && ready() && api) {
    const org = await owner();
    const full = org.all_chats && scope() === 'inbox';
    if (!org.active || !org.account_id || (org.paused && !full))
      throw new PublicError('A live connection is required.');
    if (full && query.get('excluded') === '1') {
      const excluded = await db().query(
        `SELECT id,name,is_group AS "group",muted,stopped FROM threads WHERE muted ORDER BY name,id`,
      );
      return json({ items: excluded.rows });
    }
    const page = await api.chats(org.account_id, query.get('cursor') || undefined);
    const muted = full
      ? (
          await db().query<{ id: string; stopped: boolean }>(
            'SELECT id,stopped FROM threads WHERE muted AND id=ANY($1::text[])',
            [page.items.map((c) => c.id)],
          )
        ).rows
      : [];
    return json({
      items: page.items
        .filter((c) => (scope() === 'bot' ? c.group : !c.group || scope() !== 'pilot'))
        .map(({ id, name, group }) => {
          const optOut = muted.find((t) => t.id === id);
          return { id, name, group, ...(full && { muted: !!optOut, stopped: !!optOut?.stopped }) };
        }),
      cursor: page.cursor,
    });
  }
  return json({ error: 'Private pilot access required.' }, 403);
}
async function handler(req: NextRequest) {
  try {
    return await dispatch(req);
  } catch (e) {
    if (e instanceof PublicError) return json({ error: e.message }, e.status);
    if (e instanceof SyntaxError) return json({ error: 'Invalid request.' }, 400);
    return json({ error: 'Connection unavailable. Try again shortly.' }, 503);
  }
}
export { handler as GET, handler as POST };
