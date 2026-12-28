import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  CreateAuthLinkData,
  SetComposingStatusData,
  PinMessageData,
  SendMessageData,
  StartAuthIntentData,
} from '@unipile/sdk';
import { z } from 'zod';
import { parseVoice, transcribeAttachment, voiceMarker, type VoiceNote } from './voice';

export type Chat = {
  id: string;
  name: string;
  group: boolean;
  peerId?: string;
  lastMessageId?: string;
  lastMessageAt?: string;
};
export type Account = {
  id: string;
  userId: string;
  name: string;
  active: boolean;
  requiresAuth?: true;
  restriction?: true;
};
export type RemoteMessage = {
  id: string;
  chatId: string;
  senderId: string;
  profileId?: string;
  self: boolean;
  text: string;
  at: string;
  replyTo?: string;
  voice?: VoiceNote;
};
export type ProviderEvent = { accountId: string; eventId: string } & (
  | { kind: 'new' | 'update' | 'delete'; message: RemoteMessage }
  | { kind: 'reaction'; message: RemoteMessage; removed: boolean }
  | { kind: 'connected' | 'interrupted' | 'disconnected' | 'removed'; state?: string; restriction?: true }
);
export type RemoteReaction = { self: boolean; senderId: string; value: string };

// Use the original request text before any JSON parsing or reformatting.
export function verifyWebhook(body: string, signature: string, secret: string, now = Date.now()): boolean {
  const fields = /^t=(\d{10}),\s*v0=([a-fA-F0-9]{64})$/.exec(signature);
  if (!fields || !secret || Math.abs(now - Number(fields[1]) * 1_000) > 300_000) return false;
  const expected = createHmac('sha256', secret)
    .update(fields[1] + '.')
    .update(body)
    .digest();
  return timingSafeEqual(expected, Buffer.from(fields[2], 'hex'));
}

// Unipile v2. Pick only the fields the planner uses. In particular, never pass
// contact profiles, media, text of quoted messages or provider metadata onward.
const id = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\s\x00-\x1f]+$/)
  .refine((s) => s !== '.' && s !== '..');
const iso = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
// SDK responses use lowercase. The v2 webhook documentation also shows
// uppercase provider names in event envelopes.
const instagram = z.enum(['instagram', 'INSTAGRAM']);
const event = z.object({
  id,
  account_id: id,
  account_provider: instagram,
  type: z.string(),
  created_at: iso,
  payload: z.record(z.string(), z.unknown()),
});
const account = z.object({
  id,
  provider: instagram,
  user_id: id,
  name: z.string().nullish(),
  status: z.string(),
  is_locked: z.boolean().optional(),
});
// Locking is independent of connection status. Even an unlocked account
// needs fresh authorization if a product is disconnected (including partial).
function accountStatus(a: z.infer<typeof account>) {
  if (a.status === 'running') return a.is_locked ? 'interrupted' : 'connected';
  if (a.status === 'errored' || a.status === 'degraded') return 'interrupted';
  return 'disconnected';
}
const chat = z
  .object({
    id,
    provider: instagram.optional(),
    name: z.string(),
    type: z.enum(['1to1', 'group']),
    user_id: id.nullish(),
    // Instagram may omit preview IDs. Never expose preview text.
    last_message: z.object({ id }).nullish().catch(undefined),
    last_message_timestamp: iso.nullish().catch(undefined),
    user: z.object({ specifics: z.object({ messaging_identifier: id.nullish() }).nullish() }).nullish(),
    is_readonly: z.literal(false),
    restrictions: z.array(z.string()).nullish(),
    disappearing_messages_timer: z.literal('off').nullish(),
  })
  .refine((c) => !c.restrictions?.includes('send_message'));
const deleted = z.object({ id, chat_id: id });
// The actor's profile ID can differ from their messaging ID on Instagram.
// Use the same identity for an emoji reaction and a typed reply.
const reaction = z
  .object({
    value: z
      .string()
      .max(64)
      .refine((v) => v.trim() === v && !v.includes('\uFE0F\uFE0F'))
      .transform((v) => v.replace(/\uFE0F$/, ''))
      .pipe(z.string().min(1)),
    is_sender: z.boolean(),
    sender: z.object({
      id,
      specifics: z.object({ messaging_identifier: id.nullish() }).nullish(),
    }),
  })
  .transform((r): RemoteReaction => ({
    self: r.is_sender,
    senderId: r.sender.specifics?.messaging_identifier ?? r.sender.id,
    value: r.value,
  }));
const reactionEvent = z.object({ chat_id: id, message_id: id, reaction });
const message = deleted.extend({
  provider: instagram.optional(),
  text: z.string().trim().max(4096).nullish(),
  sender_id: id,
  sender: z
    .object({
      id,
      specifics: z.object({ messaging_identifier: id }),
    })
    .optional()
    .catch(undefined),
  timestamp: iso,
  is_sender: z.boolean(),
  quoted: z.object({ id }).nullish(),
  is_hidden: z.literal(false).optional(),
  is_deleted: z.literal(false).optional(),
  is_event: z.literal(false).optional(),
  is_disappearing: z.literal(false).nullish(),
  view_mode: z.null().optional(),
  forwarded: z.null().optional(),
});

function toMessage(raw: unknown, includeVoice: boolean): RemoteMessage | null {
  const { data: m } = message.safeParse(raw);
  if (!m) return null;
  const voice = includeVoice && !m.is_sender ? parseVoice(raw) : undefined;
  const text = voice ? voiceMarker(voice.id) : m.text;
  if (!text) return null;
  return {
    id: m.id,
    chatId: m.chat_id,
    senderId: m.sender_id,
    ...(m.sender?.specifics.messaging_identifier === m.sender_id &&
      m.sender.id !== m.sender_id && { profileId: m.sender.id }),
    self: m.is_sender,
    text,
    ...(voice && { voice }),
    at: m.timestamp,
    ...(m.quoted && { replyTo: m.quoted.id }),
  };
}

function toChat(raw: unknown): Chat | null {
  const { data: c } = chat.safeParse(raw);
  if (!c) return null;
  const peerId = c.user?.specifics?.messaging_identifier ?? c.user_id;
  return {
    id: c.id,
    name: c.name,
    group: c.type === 'group',
    ...(c.last_message && { lastMessageId: c.last_message.id }),
    ...(c.last_message_timestamp && { lastMessageAt: c.last_message_timestamp }),
    ...(c.type === '1to1' && peerId && { peerId }),
  };
}

// A read of Hugo's own message may precede a reply. The read itself
// never enters conversation history and the reader ID is discarded.
const readReceipt = z.object({ chat_id: id, message_id: id, timestamp: iso });
export function parseReadHint(body: string) {
  try {
    const { data: e } = event.safeParse(JSON.parse(body));
    if (e?.type !== 'message.receipt.read') return;
    const { data: r } = readReceipt.safeParse(e.payload);
    if (r) return { accountId: e.account_id, chatId: r.chat_id, messageId: r.message_id, at: r.timestamp };
  } catch {
    return;
  }
}

// A chat update is only a hint. Never turn a preview into a message or
// forward its text, sender or title. The caller verifies the signature first.
export function parseChatUpdate(body: string) {
  try {
    const { data: e } = event.safeParse(JSON.parse(body));
    if (e?.type !== 'chat.update') return;
    const c = toChat(e.payload);
    if (c?.lastMessageAt)
      return { accountId: e.account_id, id: c.id, group: c.group, lastMessageAt: c.lastMessageAt };
  } catch {
    return;
  }
}

export function parseEvent(
  body: string,
  includeVoice = process.env.APPROVED_SCOPE === 'bot',
): ProviderEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const { data: e } = event.safeParse(raw);
  if (!e) return null;
  const base = { accountId: e.account_id, eventId: e.id };
  const p = e.payload;
  switch (e.type) {
    case 'account.add':
    case 'account.reconnect': {
      const { data: a } = account.safeParse(p.account);
      if (!a || a.id !== e.account_id) return null;
      return {
        ...base,
        kind: accountStatus(a),
        ...(a.is_locked && { restriction: true }),
        ...(typeof p.state === 'string' && { state: p.state }),
      };
    }
    case 'account.status.running':
    case 'account.unlocked':
      return { ...base, kind: 'connected' };
    case 'account.status.degraded':
    case 'account.status.errored':
      return { ...base, kind: 'interrupted' };
    case 'account.locked':
      return { ...base, kind: 'interrupted', restriction: true };
    case 'account.status.partial':
    case 'account.status.disconnected':
      return { ...base, kind: 'disconnected' };
    case 'account.remove':
      return { ...base, kind: 'removed' };
    case 'message.reaction.new':
    case 'message.reaction.delete': {
      const { data } = reactionEvent.safeParse(p);
      if (!data) return null;
      return {
        ...base,
        kind: 'reaction',
        removed: e.type === 'message.reaction.delete',
        message: {
          id: e.id,
          chatId: data.chat_id,
          replyTo: data.message_id,
          senderId: data.reaction.senderId,
          self: data.reaction.self,
          text: data.reaction.value,
          at: e.created_at,
        },
      };
    }
    case 'message.new':
    case 'message.update': {
      if (p.is_deleted !== true) {
        const m = toMessage(p, includeVoice);
        if (!m) return null;
        return { ...base, kind: e.type === 'message.new' ? 'new' : 'update', message: m };
      }
      // Some providers also represent removals as message updates.
    }
    case 'message.delete': {
      const { data: d } = deleted.safeParse(p);
      if (!d) return null;
      return {
        ...base,
        kind: 'delete',
        message: { id: d.id, chatId: d.chat_id, senderId: '', self: false, at: e.created_at, text: '' },
      };
    }
    default:
      return null;
  }
}

export class ProviderError extends Error {
  constructor(
    readonly status?: number,
    readonly retryAfter?: number,
  ) {
    super(status ? 'Unipile returned HTTP ' + status : 'Unipile response unavailable or invalid');
  }
}

// A local admission decision before fetch. Unlike an ambiguous send failure,
// callers can safely defer this work without reconciling sent messages.
export class CapacityHeld extends ProviderError {
  constructor(seconds: number) {
    super(429, seconds);
  }
}

// These are the only labels the client emits to diagnostics. Never derive
// them from a live URL, query parameters, request body or exception text.
export const providerRoutes = {
  authLink: 'POST /auth/link',
  authIntent: 'POST /auth/intent',
  account: 'GET /accounts/{account_id}',
  remove: 'DELETE /accounts/{account_id}',
  chats: 'GET /{account_id}/chats',
  chat: 'GET /{account_id}/chats/{chat_id}',
  messages: 'GET /{account_id}/chats/{chat_id}/messages',
  reactions: 'GET /{account_id}/chats/{chat_id}/messages/{message_id}/reactions',
  attachment: 'GET /{account_id}/chats/{chat_id}/messages/{message_id}/attachments/{attachment_id}',
  typing: 'POST /{account_id}/chats/{chat_id}/composing',
  pin: 'POST /{account_id}/chats/{chat_id}/messages/{message_id}/pin',
  send: 'POST /{account_id}/chats/{chat_id}/messages/send',
} as const;
export type ProviderRoute = keyof typeof providerRoutes;

export function retrySeconds(headers: Headers) {
  const retry = headers.get('retry-after');
  const seconds =
    retry && /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry ?? '') - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : undefined;
}

function segment(value: string): string {
  if (!id.safeParse(value).success) throw new ProviderError();
  return encodeURIComponent(value);
}

const page = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullish() });
const reactionPage = page.extend({
  data: z.array(reaction),
  total_count: z.number().int().nonnegative().nullish(),
});
const extensionPair = z.object({
  object: z.literal('AuthenticationCheckpoint'),
  intent_id: id,
  checkpoint: z.object({
    type: z.literal('UNILOGIN'),
    extension_code: z
      .string()
      .regex(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}(?:-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}){2}$/),
    extension_code_expires_at: iso,
    expires_at: iso,
  }),
});

export class Unipile {
  protected supportsAfter = true;

  // Optional telemetry for successful history reads, scoped to this request.
  protected onHistoryHeaders?(accountId: string, headers: Headers, directory?: boolean): Promise<void>;

  constructor(private readonly apiKey: string) {
    if (!apiKey.trim()) throw new ProviderError();
  }

  protected providerFetch(
    route: ProviderRoute,
    accountId: string | undefined,
    dispatch: () => Promise<Response>,
    _chatId?: string,
  ) {
    return dispatch();
  }

  private async request(
    route: ProviderRoute,
    accountId: string | undefined,
    path: string,
    body?: object,
    options: { timeout?: number; chatId?: string } = {},
  ): Promise<unknown> {
    try {
      const historyAccount = route === 'messages' || route === 'chats' ? accountId : undefined;
      const response = await this.providerFetch(
        route,
        accountId,
        () =>
          fetch('https://api.unipile.com/v2/' + path, {
            method: providerRoutes[route].split(' ')[0],
            headers: {
              'X-API-KEY': this.apiKey,
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...(historyAccount && { 'Cache-Control': 'no-cache' }),
            },
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(options.timeout ?? 10000),
            body: body && JSON.stringify(body),
          }),
        options.chatId,
      );
      if (!response.ok) throw new ProviderError(response.status, retrySeconds(response.headers));
      const result: unknown = await response.json();
      if (historyAccount && this.onHistoryHeaders) {
        // Diagnostics must never turn a successful read into a failed delivery.
        await this.onHistoryHeaders(historyAccount, response.headers, route === 'chats').catch(() => {});
      }
      return result;
    } catch (err) {
      // Network exceptions and provider errors can contain identifiers or credentials.
      throw err instanceof ProviderError ? err : new ProviderError();
    }
  }

  async authLink(
    callback: string,
    state: string,
    reconnectId?: string,
    login?: { method: 'credentials'; loginHint?: string },
  ): Promise<string> {
    const request = {
      ...(reconnectId ? { account_id: reconnectId } : { providers: 'instagram' }),
      redirect_uri: callback,
      state,
      expires_on: new Date(Date.now() + 600_000).toISOString(),
      config: {
        instagram: { allow_methods: [login?.method ?? 'unilogin'] },
        ...(login?.loginHint && { global: { login_hint: login.loginHint } }),
      },
    } satisfies NonNullable<CreateAuthLinkData['body']>;
    const raw = await this.request('authLink', reconnectId, 'auth/link', request);
    const { data } = z.object({ link: z.url() }).safeParse(raw);
    if (!data) throw new ProviderError();
    const link = new URL(data.link);
    if (link.origin !== 'https://auth.unipile.com' || link.username || link.password)
      throw new ProviderError();
    return link.href;
  }

  async pairExtension(state: string, reconnectId?: string): Promise<{ code: string; expiresAt: string }> {
    if (!state.trim() || (reconnectId !== undefined && !id.safeParse(reconnectId).success))
      throw new ProviderError();
    const request = {
      provider: 'instagram',
      unilogin: true,
      state,
      ...(reconnectId && { account_id: reconnectId }),
    } satisfies NonNullable<StartAuthIntentData['body']>;
    const raw = await this.request('authIntent', reconnectId, 'auth/intent', request);
    const { data } = extensionPair.safeParse(raw);
    if (!data) throw new ProviderError();
    // Pairing is not proof of connection. The signed account webhook binds
    // the result to state, so only the short-lived code needs to leave here.
    const c = data.checkpoint;
    const expiresAt = Math.min(Date.parse(c.expires_at), Date.parse(c.extension_code_expires_at));
    if (expiresAt <= Date.now()) throw new ProviderError();
    return { code: c.extension_code, expiresAt: new Date(expiresAt).toISOString() };
  }

  async account(accountId: string): Promise<Account> {
    const raw = await this.request('account', accountId, 'accounts/' + segment(accountId));
    const { data: a } = account.safeParse(raw);
    if (!a || a.id !== accountId) throw new ProviderError();
    const status = accountStatus(a);
    return {
      id: a.id,
      userId: a.user_id,
      name: a.name || 'Instagram',
      active: status === 'connected',
      ...(a.is_locked && { restriction: true }),
      ...(status === 'disconnected' && { requiresAuth: true }),
    };
  }

  async chats(accountId: string, cursor?: string): Promise<{ items: Chat[]; cursor?: string }> {
    const query = new URLSearchParams({ limit: '20' });
    if (cursor) query.set('cursor', cursor);
    const raw = await this.request('chats', accountId, segment(accountId) + '/chats?' + query);
    const { data } = page.safeParse(raw);
    if (!data) throw new ProviderError();
    return {
      items: data.data.map(toChat).filter((c) => c !== null),
      ...(data.next_cursor && { cursor: data.next_cursor }),
    };
  }

  async chat(accountId: string, chatId: string, lookup?: 'webhook'): Promise<Chat> {
    const result = toChat(
      await this.request('chat', accountId, segment(accountId) + '/chats/' + segment(chatId), undefined, {
        chatId,
      }),
    );
    // A different ID is only a candidate for a separate message-proof check.
    // Selection and delivery must always address the exact requested ID.
    if (!result || (result.id !== chatId && lookup !== 'webhook')) throw new ProviderError();
    return result;
  }

  async messages(accountId: string, chatId: string, after?: Date): Promise<RemoteMessage[]> {
    const query = new URLSearchParams({ limit: '20' });
    const path = segment(accountId) + '/chats/' + segment(chatId) + '/messages?';
    if (after && this.supportsAfter) query.set('after', after.toISOString());
    const read = () => this.request('messages', accountId, path + query, undefined, { chatId });
    const raw = await read().catch((error) => {
      // Instagram can reject the SDK's date filter with HTTP 501. Only
      // retry this bounded GET. The local cutoff still applies below.
      if (!query.has('after') || !(error instanceof ProviderError) || error.status !== 501) throw error;
      this.supportsAfter = false;
      query.delete('after');
      return read();
    });
    const { data } = page.safeParse(raw);
    if (!data) throw new ProviderError();
    return data.data
      .map((raw) => toMessage(raw, process.env.APPROVED_SCOPE === 'bot'))
      .filter(
        (m): m is RemoteMessage =>
          m !== null && m.chatId === chatId && (!after || Date.parse(m.at) > after.getTime()),
      )
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  async voiceText(accountId: string, m: RemoteMessage): Promise<string | undefined> {
    if (!m.voice || m.self || m.voice.unavailable || process.env.APPROVED_SCOPE !== 'bot') return;
    return (
      m.voice.transcript ??
      transcribeAttachment(
        this.apiKey,
        {
          account_id: accountId,
          chat_id: m.chatId,
          message_id: m.id,
          attachment_id: m.voice.id,
        },
        segment,
        (url, init) => this.providerFetch('attachment', accountId, () => fetch(url, init), m.chatId),
      )
    );
  }

  async reactions(accountId: string, chatId: string, messageId: string): Promise<RemoteReaction[]> {
    const path =
      segment(accountId) + '/chats/' + segment(chatId) + '/messages/' + segment(messageId) + '/reactions';
    const query = new URLSearchParams({ limit: '20' });
    const seen = new Set<string>();
    const actors = new Map<string, RemoteReaction>();
    let offset = 0;
    // A truncated or ambiguous snapshot must never authorize a reminder.
    for (let i = 0; i < 25; i++) {
      const { data: result } = reactionPage.safeParse(
        await this.request('reactions', accountId, path + '?' + query, undefined, { chatId }),
      );
      if (!result) throw new ProviderError();
      for (const item of result.data) {
        const key = item.self ? 'owner' : 'peer:' + item.senderId;
        const previous = actors.get(key);
        if (previous && previous.value !== item.value) throw new ProviderError();
        actors.set(key, item);
      }
      offset += result.data.length;
      if (result.next_cursor) {
        if (seen.has(result.next_cursor)) throw new ProviderError();
        seen.add(result.next_cursor);
        query.delete('offset');
        query.set('cursor', result.next_cursor);
      } else if (result.total_count != null && offset < result.total_count) {
        if (!result.data.length) throw new ProviderError();
        query.delete('cursor');
        query.set('offset', String(offset));
      } else {
        if (result.total_count != null && actors.size < result.total_count) throw new ProviderError();
        return [...actors.values()];
      }
    }
    throw new ProviderError();
  }

  async typing(accountId: string, chatId: string): Promise<void> {
    const query = { action: 'typing' } satisfies SetComposingStatusData['query'];
    const path =
      segment(accountId) + '/chats/' + segment(chatId) + '/composing?' + new URLSearchParams(query);
    const result = await this.request('typing', accountId, path, undefined, { timeout: 1800, chatId });
    if (!z.object({ object: z.literal('ComposingSet') }).safeParse(result).success) throw new ProviderError();
  }

  async pinMessage(accountId: string, chatId: string, messageId: string, pinned: boolean): Promise<void> {
    const path =
      segment(accountId) + '/chats/' + segment(chatId) + '/messages/' + segment(messageId) + '/pin';
    const body = { pin_status: pinned } satisfies PinMessageData['body'];
    const result = await this.request('pin', accountId, path, body, { chatId });
    if (!z.object({ object: z.literal('MessagePinUpdated') }).safeParse(result).success)
      throw new ProviderError();
  }

  async send(accountId: string, chatId: string, text: string, quoteId?: string): Promise<{ id: string }> {
    const request = { text, ...(quoteId && { quote_id: quoteId }) } satisfies SendMessageData['body'];
    const raw = await this.request(
      'send',
      accountId,
      segment(accountId) + '/chats/' + segment(chatId) + '/messages/send',
      request,
      { chatId },
    );
    // Single text sends must resolve to exactly one ID. Ambiguous success must
    // be reconciled from the account's sent messages, never blindly retried.
    const { data } = z.object({ message_id: z.union([id, z.tuple([id])]) }).safeParse(raw);
    if (!data) throw new ProviderError();
    return { id: typeof data.message_id === 'string' ? data.message_id : data.message_id[0] };
  }

  async remove(accountId: string): Promise<void> {
    const raw = await this.request('remove', accountId, 'accounts/' + segment(accountId));
    if (!z.object({ success: z.literal(true) }).safeParse(raw).success) throw new ProviderError();
  }
}
