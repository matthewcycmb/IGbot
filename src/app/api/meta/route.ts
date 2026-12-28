import { after } from 'next/server';
import { inCloud } from '../../../server/cloud-control';
import { wakeCloud } from '../../../server/cloud';
import { directMessages, equal, scope } from '../../../server/config';
import { parseMetaEvents, verifyMetaSignature } from '../../../server/meta-events';
import { ingestSignedMeta } from '../../../server/meta-ingress';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 180;

const maxBody = 4 * 1024 * 1024;
const respond = (status: number, body = '') =>
  new Response(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
const strong = (s: string | undefined): s is string => !!s && s.length >= 32 && !/\s/.test(s);

// Meta validates the callback before account subscription or DM cutover.
export function GET(req: Request) {
  const expected = process.env.META_VERIFY_TOKEN;
  if (
    scope() !== 'bot' ||
    !strong(expected) ||
    expected === process.env.META_APP_SECRET ||
    expected === process.env.META_IG_ACCESS_TOKEN
  )
    return respond(503);
  const params = new URL(req.url).searchParams;
  const challenge = params.get('hub.challenge');
  if (
    ['hub.mode', 'hub.verify_token', 'hub.challenge'].some((name) => params.getAll(name).length !== 1) ||
    params.get('hub.mode') !== 'subscribe' ||
    !equal(params.get('hub.verify_token') ?? '', expected) ||
    !challenge ||
    !/^\d{1,32}$/.test(challenge)
  )
    return respond(403);
  return respond(200, challenge);
}

async function bodyBytes(req: Request) {
  if (!req.body || Number(req.headers.get('content-length')) > maxBody) return;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.length;
    if (size > maxBody) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
}

export async function POST(req: Request) {
  const secret = process.env.META_APP_SECRET;
  const accountId = process.env.META_IG_ACCOUNT_ID;
  if (
    !directMessages() ||
    !strong(secret) ||
    secret === process.env.META_VERIFY_TOKEN ||
    secret === process.env.META_IG_ACCESS_TOKEN ||
    !accountId ||
    !/^[1-9]\d{0,31}$/.test(accountId)
  )
    return respond(503);
  const signature = req.headers.get('x-hub-signature-256');
  if (!signature) return respond(401);
  let payload: unknown;
  try {
    const bytes = await bodyBytes(req);
    if (!bytes) return respond(413);
    if (!verifyMetaSignature(bytes, signature, secret)) return respond(401);
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return respond(400);
  }
  const events = parseMetaEvents(payload, accountId);
  if (!events.length) return respond(200);
  try {
    // Acknowledge after persistence. If the wake fails the cron still sees
    // committed events. The official webhook never starts Unipile DM polling.
    if ((await ingestSignedMeta(events)) && inCloud())
      after(() =>
        wakeCloud().catch(() => console.warn('Hugo queue will resume on the next scheduled check')),
      );
    return respond(200);
  } catch {
    // A transient failure must prompt redelivery without emitting the body,
    // credentials, user identity or provider exception in an error page.
    return respond(503);
  }
}
