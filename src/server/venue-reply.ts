import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { localZone } from '../zone';
import type { ActionRequest, ActionResult } from './action-provider';
import { connectorEnv } from './connector-config';
import { reservationSubject } from './email-tables';
import { resolveRestaurant } from './reservation-directory';
import { toolBinding } from './tool-connectors';

const gmailId = z.string().regex(/^[0-9a-f]{1,64}$/);
const message = z.object({
  id: gmailId,
  threadId: gmailId,
  internalDate: z
    .string()
    .regex(/^\d{13}$/)
    .transform(Number),
  labelIds: z.array(z.string()),
  payload: z.object({
    headers: z
      .array(
        z.object({
          name: z.string().regex(/^[!-9;-~]{1,128}$/),
          value: z.string().max(8192),
        }),
      )
      .max(200),
    mimeType: z.string().optional(),
    filename: z.literal('').optional(),
    body: z.object({ data: z.string().optional(), attachmentId: z.never().optional() }).optional(),
    parts: z.array(z.never()).max(0).optional(),
  }),
});
type Message = z.infer<typeof message>;

// The caller verified consent, the quote and current account ownership before
// entry. Keep that connection fixed across the two read-only Gmail requests.
function gmailReader() {
  const binding = toolBinding('email');
  const env = connectorEnv();
  const key = env.COMPOSIO_API_KEY;
  if (!binding || !key || !env.IGBOT_GMAIL_ACCOUNT_ID || !env.IGBOT_COMPOSIO_USER_ID) throw Error();
  return async (path: string) => {
    if (process.env.IGBOT_TABLE_EMAIL !== '1' || toolBinding('email') !== binding) throw Error();
    const response = await fetch('https://backend.composio.dev/api/v3/tools/execute/proxy', {
      method: 'POST',
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        connected_account_id: env.IGBOT_GMAIL_ACCOUNT_ID,
        user_id: env.IGBOT_COMPOSIO_USER_ID,
        method: 'GET',
        endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/' + path,
      }),
    });
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.match(/^application\/json\b/i)
    )
      throw Error();
    // No attachments, file downloads, offloaded results or unbounded threads.
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let remaining = 128 * 1024;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) {
        await reader.cancel();
        throw Error();
      }
      chunks.push(value);
    }
    if (process.env.IGBOT_TABLE_EMAIL !== '1' || toolBinding('email') !== binding) throw Error();
    const envelope = z.object({
      status: z.literal(200),
      successful: z.literal(true).optional(),
      error: z.null().optional(),
      data: z.object({ error: z.null().optional() }).passthrough(),
    });
    return envelope.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).data;
  };
}

function header(m: Message, name: string) {
  const entries = m.payload.headers.filter((h) => h.name.toLowerCase() === name);
  if (entries.length !== 1) throw Error();
  const value = entries[0].value.replace(/\r?\n[ \t]+/g, ' ').trim();
  if (!value || /[\p{Cc}\p{Cf}]/u.test(value)) throw Error();
  return value;
}

function mailbox(field: string) {
  // Accept one bare mailbox or a simple display name with one mailbox.
  const match = /^(?:[^<>,;:@()\\]*<([^<>]+)>|([^<>]+))$/.exec(field);
  return z
    .email()
    .parse(match?.[1] ?? match?.[2])
    .toLowerCase();
}

function checkEnvelope(m: Message, to: string) {
  if (
    m.labelIds.some((label) => ['SPAM', 'TRASH', 'DRAFT'].includes(label)) ||
    m.payload.headers.some((h) =>
      /^(?:cc|bcc|sender|reply-to|auto-submitted|list-id|resent-.+)$/i.test(h.name),
    ) ||
    mailbox(header(m, 'to')) !== to
  )
    throw Error();
  const id = header(m, 'message-id');
  if (!/^<[^<>\s@]+@[^<>\s@]+>$/.test(id)) throw Error();
  return id;
}

// Rely only on Gmail's own authentication result in the connected mailbox.
// Accept a narrow subset of the header syntax and require exact domain alignment.
function authenticated(m: Message, email: string) {
  const [server, ...results] = header(m, 'authentication-results')
    .toLowerCase()
    .split(';')
    .map((part) => part.trim());
  if (server !== 'mx.google.com' || mailbox(header(m, 'from')) !== email) return false;
  const domain = email.split('@')[1];
  const dkim = results.filter((s) => /^dkim\s*=/.test(s));
  const dmarc = results.filter((s) => /^dmarc\s*=/.test(s));
  if (dkim.length !== 1 || dmarc.length !== 1) return false;
  const identity = /^dmarc=pass(?: \([a-z0-9=_ .-]+\))? header\.from=(\S+)$/.exec(dmarc[0]);
  if (identity?.[1] !== domain || !/^dkim=pass(?: header\.[a-z]+=[^\s()]+)+$/.test(dkim[0])) return false;
  const signatures = dkim[0].split(' ').filter((field) => /^header\.[id]=/.test(field));
  return (
    signatures.length > 0 &&
    signatures.every(
      (field) =>
        field === 'header.d=' + domain || field === 'header.i=@' + domain || field === 'header.i=' + email,
    )
  );
}

function exactBody(m: Message, expected: string) {
  const data = m.payload.body?.data;
  if (
    m.payload.mimeType !== 'text/plain' ||
    !data ||
    data.length > 128 ||
    m.payload.headers.some(
      (h) => h.name.toLowerCase() === 'content-disposition' && h.value.trim().toLowerCase() !== 'inline',
    )
  )
    return false;
  // Compare encoded bytes directly. Never search quoted history for a match.
  return ['', '\n', '\r\n'].some((tail) => {
    const line = Buffer.from(expected + tail);
    return (
      data === line.toString('base64url') ||
      data === line.toString('base64').replaceAll('+', '-').replaceAll('/', '_')
    );
  });
}

export async function checkVenueReply(
  input: ActionRequest,
  messageRef: string,
  sentAfterMs: number,
): Promise<ActionResult> {
  const id = /^gmail-([0-9a-f]{1,64})$/.exec(messageRef)?.[1];
  if (!id) return { status: 'unknown' };
  const unknown = { status: 'unknown', reference: messageRef } as const;
  try {
    const request = /^([^·]+) · ([1-8]) people · (\d{4}-\d\d-\d\d) at (\d\d:\d\d)$/.exec(input.request);
    if (
      input.kind !== 'restaurant' ||
      !request ||
      !Number.isSafeInteger(sentAfterMs) ||
      sentAfterMs < Date.now() - 86400000 ||
      sentAfterMs > Date.now()
    )
      return unknown;
    const [, place, count, day, time] = request;
    const email = resolveRestaurant(place)?.email?.toLowerCase();
    const zone = localZone('America/Vancouver', day + 'T12:00:00Z');
    const at = Temporal.PlainDateTime.from(day + 'T' + time).toZonedDateTime(zone, {
      disambiguation: 'reject',
    }).epochMilliseconds;
    if (!email || at <= Date.now()) return unknown;
    const subject = reservationSubject(input);
    const get = gmailReader();
    const sent = message.parse(await get('messages/' + id + '?format=metadata'));
    if (
      sent.id !== id ||
      !sent.labelIds.includes('SENT') ||
      sent.internalDate < sentAfterMs ||
      sent.internalDate > Date.now() ||
      header(sent, 'subject') !== subject
    )
      return unknown;
    const sentId = checkEnvelope(sent, email);
    const owner = mailbox(header(sent, 'from'));
    if (owner === email) return unknown;
    const thread = z
      .object({ id: z.literal(sent.threadId), messages: z.array(message).min(1).max(2) })
      .parse(await get('threads/' + sent.threadId + '?format=full'));
    const [copy, reply] = thread.messages;
    if (
      copy.id !== sent.id ||
      copy.threadId !== sent.threadId ||
      copy.internalDate !== sent.internalDate ||
      !copy.labelIds.includes('SENT') ||
      header(copy, 'subject') !== subject ||
      checkEnvelope(copy, email) !== sentId ||
      mailbox(header(copy, 'from')) !== owner
    )
      return unknown;
    if (!reply) return { status: 'pending', reference: messageRef };
    if (
      reply.id === id ||
      reply.threadId !== sent.threadId ||
      reply.labelIds.includes('SENT') ||
      reply.internalDate <= sent.internalDate ||
      reply.internalDate > Date.now() ||
      at <= Date.now() ||
      checkEnvelope(reply, owner) === sentId ||
      header(reply, 'in-reply-to') !== sentId ||
      header(reply, 'subject') !== 'Re: ' + subject ||
      !authenticated(reply, email) ||
      !exactBody(reply, 'Confirmed ' + day + ' ' + time + ' for ' + count)
    )
      return unknown;
    return { status: 'confirmed', reference: 'gmail-' + reply.id };
  } catch {
    // Private message contents and provider failures never leave the verifier.
    return unknown;
  }
}
