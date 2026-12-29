import { createHmac } from 'node:crypto';
import { unescape as decodeQueryComponent } from 'node:querystring';
import { z } from 'zod';
import { retrySeconds } from '../provider';
import { hugoWelcome } from '../group-welcome';
import { origin } from './config';
import { metaWindowMs } from './meta-config';

// Only these static templates may reach the request ledger.
export const metaRoutes = {
  identity: 'GET /me',
  assignments: 'GET /me/assigned_instagram_accounts',
  subscriptions: 'GET /{account_id}/subscribed_apps',
  subscribe: 'POST /{account_id}/subscribed_apps',
  conversations: 'GET /{account_id}/conversations',
  conversation: 'GET /{conversation_id}',
  send: 'POST /{account_id}/messages',
  typing: 'POST /{account_id}/messages (typing)',
} as const;
export type MetaRoute = (typeof metaRoutes)[keyof typeof metaRoutes];
export const metaFields = ['messages', 'message_reactions'] as const;
export const metaWelcome = hugoWelcome;
export const setupInfo = `verify your email for automatic receipts. save your booking details once and link Google Calendar, or just tell me what you need.`;
export const receiptInvite =
  'Want this receipt by email too? Open this link within 10 minutes and verify once. I’ll email this one and future receipts automatically.';
export const reminderInvite =
  'Verify your email in setup, then reply “email reminder” here. No email reminder is scheduled yet.';
const linkHint = '\n\nOpen this link or copy it into your browser.\n';
type Transport = (route: MetaRoute, dispatch: () => Promise<Response>) => Promise<Response>;

export class MetaError extends Error {
  constructor(
    readonly kind:
      'configuration' | 'auth' | 'restriction' | 'rate_limit' | 'window' | 'invalid' | 'unavailable',
    readonly status?: number,
    readonly code?: number,
    readonly retryAfter?: number,
    readonly subcode?: number,
  ) {
    super('Instagram Graph API ' + kind);
  }
}

const graphError = z.object({
  code: z.number().int().optional(),
  error_subcode: z.number().int().optional(),
});
// A malformed button payload is a definitive rejection. Code 100 alone also
// covers safety and recipient restrictions, so it cannot authorize a retry.
class ButtonRejected extends MetaError {}
const buttonRejection = z.object({
  error: z.object({
    code: z.literal(100),
    error_subcode: z.literal(2018397),
    is_transient: z.literal(false).optional(),
  }),
  message_id: z.never().optional(),
  recipient_id: z.never().optional(),
});
// Use only machine codes. Graph error messages and network exceptions may
// include request content, credentials, account IDs or user information.
export function graphFailure(response: Response, error: unknown) {
  const { code, error_subcode: sub } = graphError.safeParse(error).data ?? {};
  const status = response.status;
  const fail = (kind: MetaError['kind']) =>
    new MetaError(
      kind,
      status,
      code,
      kind === 'rate_limit' ? retrySeconds(response.headers) : undefined,
      sub,
    );
  if (code === 10 && [2534022, 2018278, 2018065].includes(sub ?? 0)) return fail('window');
  if (
    code === 368 ||
    (code === 190 && sub === 459) ||
    (code === 10 && sub === 1893063) ||
    (code === 100 && sub === 2534029) ||
    (code === 613 && sub === 2018338)
  )
    return fail('restriction');
  if (status === 429 || [4, 17, 32, 341, 613].includes(code ?? 0)) return fail('rate_limit');
  if (code === 551 || (code === 200 && sub === 1545041) || (code === 10 && sub === 2018108))
    return fail('invalid');
  if (
    status === 401 ||
    status === 403 ||
    [3, 10, 102, 190].includes(code ?? 0) ||
    (code && code >= 200 && code <= 299)
  )
    return fail('auth');
  return fail(status >= 400 && status < 500 && code !== 1 && code !== 2 ? 'invalid' : 'unavailable');
}

// Graph IDs can exceed the safe integer range. Never round a legacy numeric ID.
const decimal = /^[1-9]\d{0,31}$/;
const account = z.union([z.string().regex(decimal), z.number().int().positive().transform(String)]);
const mid = z
  .string()
  .regex(/^[^\s\x00-\x1f]{1,512}$/)
  .refine((v) => v !== '.' && v !== '..');
const user = z.object({ user_id: account, username: z.string().regex(/^[a-z0-9_.]{1,30}$/i) });
const field = z.string().regex(/^[a-z][a-z0-9_]{0,79}$/);
const page = z.object({ paging: z.object({ next: z.never().optional() }).optional() });
const assignments = page.extend({
  data: z.array(z.object({ id: account, username: user.shape.username })),
});
const subscriptions = page.extend({
  // Unified Login returns app_id on /subscribed_apps. Older Graph
  // payloads use id. Never accept contradictory IDs on the same row.
  data: z.array(
    z
      .object({ id: account.optional(), app_id: account.optional(), subscribed_fields: z.array(field) })
      .refine(({ id, app_id }) => !!(id ?? app_id) && (!id || !app_id || id === app_id))
      .transform((row) => ({ ...row, id: row.app_id ?? row.id })),
  ),
});
const conversation = page.extend({ data: z.tuple([z.object({ id: mid })]) });
const participant = z.object({ id: account });
// Unified Login can ignore user_id. Read participant metadata only, then
// expand the one conversation belonging to this exact pair. Never follow a
// returned paging URL or select by list position, username or latest activity.
const unifiedIndex = z.object({
  data: z.array(z.object({ id: mid, participants: z.unknown().optional() })).max(100),
});
const pair = page.extend({ data: z.tuple([participant, participant]) });
const item = z.object({
  id: mid,
  // The API returns timezone offsets such as +0000. Do not let Date.parse
  // silently interpret a timezone-free or malformed value as local time.
  created_time: z
    .string()
    .transform((v) => v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
    .pipe(z.iso.datetime({ offset: true })),
  from: participant,
  to: page.extend({ data: z.tuple([participant]) }),
  message: z.string().nullish(),
  attachments: z.unknown().optional(),
  shares: z.unknown().optional(),
  reply_to: z.object({ mid }).nullish(),
});
// Unified Login can return more rows than the requested field limit. Check
// both participants on the whole bounded page before keeping only the newest.
const history = z.object({ id: mid, messages: z.object({ data: z.array(item).min(1).max(100) }) });
// Process-local hints for repeated private form submissions only. A hit
// skips the participant directory, never the fresh message read. No tokens,
// participants, message bodies or client instances are kept in this map.
const bookingChats = new Map<string, { id: string; until: number }>();
const bookingChatLimit = 256;
const bookingChatLifetime = 5 * 60_000;
const receipt = z.object({ recipient_id: account, message_id: mid });
export function fitsMetaText(text: string) {
  return text.trim().length > 0 && Buffer.byteLength(text, 'utf8') <= 1000;
}

function publicOrigin() {
  const base = origin();
  const site = URL.parse(base);
  if (!site || site.protocol !== 'https:' || site.origin !== base) throw new MetaError('configuration');
  return base;
}

// This token comes from sealed delivery metadata, never the wording of a DM.
// Only put it in the URL fragment, so HTTP request paths and logs omit it.
function setupMessages(
  token: string,
  prompt: typeof metaWelcome | typeof setupInfo | typeof receiptInvite | typeof reminderInvite,
) {
  if (!/^[\w-]{43}$/.test(token)) throw new MetaError('invalid');
  const url = publicOrigin() + '/connect#' + token;
  const text = prompt + (prompt === receiptInvite ? '\n' : linkHint) + url;
  if (!fitsMetaText(text)) throw new MetaError('configuration');
  return {
    plain: { text },
    buttons: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: prompt,
          buttons: [
            { type: 'web_url', title: prompt === receiptInvite ? 'Email receipts' : 'Set up Hugo', url },
            { type: 'postback', title: 'Maybe later', payload: 'HUGO_SETUP_LATER' },
          ],
        },
      },
    },
  };
}

// A copied handoff may be inside a redirect or doubly encoded by a share
// sheet. Decode only for detection. Public waitlist URLs and /cart/variant:count
// still work, even when the surrounding text contains a literal percent sign.
export function hasPrivateActionLink(text: string) {
  let path = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  for (let i = 0; i < 2 && path.includes('%'); i++)
    path = decodeQueryComponent(path)
      .normalize('NFKC')
      .replace(/\p{Cf}/gu, '');
  return (
    /\/(?:cart(?:#[\w-]{16,}|\/c\/)|waitlist(?:\/live)?#[\w-]{43})/i.test(path) ||
    /browserbase\.com\/devtools-fullscreen\/inspector\.html\?/i.test(path) ||
    /gosnappy\.io\/lineup\/?\?(?:[^\s#]*&)?(?:telephone|name)=/i.test(path)
  );
}

// History may return the private plain-link fallback after a missed webhook.
// Keep only the original prompt for echo detection, even for an older template.
function historyText(text: string, self: boolean) {
  if (/\/api\/hugo-confirmation\/[\w-]{43}\.png/.test(text)) return '';
  if (hasPrivateActionLink(text)) return '';
  if (text.includes('buy.stripe.com/') && text.includes('client_reference_id=')) return '';
  const link = /\/connect#[\w-]{43}/.test(text);
  if (!self) return link ? '' : text;
  if (link && text.startsWith(setupInfo)) return setupInfo;
  if (link && text.startsWith(receiptInvite)) return receiptInvite;
  if (link && text.startsWith(reminderInvite)) return reminderInvite;
  return link || text.startsWith(metaWelcome + linkHint) ? metaWelcome : text;
}

export class MetaClient {
  readonly accountId: string;
  readonly #token: string;
  readonly #version: string;
  readonly #appId?: string;
  readonly #origin: 'https://graph.instagram.com' | 'https://graph.facebook.com';
  constructor(
    private readonly transport: Transport = (_route, dispatch) => dispatch(),
    accessToken = process.env.META_IG_ACCESS_TOKEN,
  ) {
    // Pin the token and its host together. Never infer a host from a token,
    // follow paging URLs or try the other login type after a failed request.
    const login = process.env.META_LOGIN ?? 'instagram';
    if (login !== 'instagram' && login !== 'unified') throw new MetaError('configuration');
    this.#origin = login === 'unified' ? 'https://graph.facebook.com' : 'https://graph.instagram.com';
    this.accountId = process.env.META_IG_ACCOUNT_ID ?? '';
    this.#appId = process.env.META_IG_APP_ID;
    this.#token = accessToken ?? '';
    this.#version = process.env.META_GRAPH_VERSION || 'v27.0';
    if (
      !decimal.test(this.accountId) ||
      !/^[\x21-\x7e]+$/.test(this.#token) ||
      !/^v\d+\.\d+$/.test(this.#version)
    )
      throw new MetaError('configuration');
  }

  private async request(
    route: MetaRoute,
    path: string,
    body?: object,
    preflight?: () => void,
  ): Promise<unknown> {
    try {
      const response = await this.transport(route, () => {
        preflight?.();
        return fetch(this.#origin + '/' + this.#version + '/' + path, {
          method: route.startsWith('POST ') ? 'POST' : 'GET',
          headers: {
            Authorization: 'Bearer ' + this.#token,
            Accept: 'application/json',
            ...(body && { 'Content-Type': 'application/json' }),
          },
          ...(body && { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(route === metaRoutes.typing ? 1800 : 10000),
          redirect: 'error',
          cache: 'no-store',
        });
      });
      const payload: unknown = await response.json().catch(() => undefined);
      const error = payload && typeof payload === 'object' && 'error' in payload ? payload.error : undefined;
      if (route === metaRoutes.send && response.status === 400 && buttonRejection.safeParse(payload).success)
        throw new ButtonRejected('invalid', 400, 100, undefined, 2018397);
      if (!response.ok || error) throw graphFailure(response, error);
      return payload;
    } catch (error) {
      // A lost send response is ambiguous. Never retry on a second transport.
      throw error instanceof MetaError ? error : new MetaError('unavailable');
    }
  }

  async identity() {
    if (this.#origin === 'https://graph.facebook.com') {
      // Unified Login's /me is a system user. Its token may cover several
      // Instagram accounts. Hugo must match by both IG ID and username.
      const data = await this.request(
        metaRoutes.assignments,
        'me/assigned_instagram_accounts?fields=id,username',
      );
      const matches = assignments
        .safeParse(data)
        .data?.data.filter(
          (user) => user.id === this.accountId || user.username.toLowerCase() === 'hugothedog.co',
        );
      if (
        matches?.length !== 1 ||
        matches[0].id !== this.accountId ||
        matches[0].username.toLowerCase() !== 'hugothedog.co'
      )
        throw new MetaError('auth');
      return matches[0];
    }
    const data = await this.request(metaRoutes.identity, 'me?fields=user_id,username');
    // /me can return the profile itself or a single item in data. The id
    // field is app-scoped. Only user_id matches the webhook account.
    const profile =
      data && typeof data === 'object' && 'data' in data
        ? z.tuple([user]).safeParse(data.data).data?.[0]
        : user.safeParse(data).data;
    if (!profile || profile.user_id !== this.accountId) throw new MetaError('auth');
    return { id: profile.user_id, username: profile.username };
  }

  async subscriptions() {
    if (!this.#appId || !decimal.test(this.#appId)) throw new MetaError('configuration');
    const data = await this.request(metaRoutes.subscriptions, this.accountId + '/subscribed_apps');
    const result = subscriptions.safeParse(data);
    if (!result.success) throw new MetaError('unavailable');
    const matching = result.data.data.filter((app) => app.id === this.#appId);
    if (matching.length > 1) throw new MetaError('invalid');
    return matching[0]?.subscribed_fields ?? [];
  }

  async subscribe(fields: readonly string[] = metaFields) {
    if (!this.#appId || !decimal.test(this.#appId)) throw new MetaError('configuration');
    if (!fields.length || !fields.every((f) => field.safeParse(f).success)) throw new MetaError('invalid');
    const path = this.accountId + '/subscribed_apps?subscribed_fields=' + [...new Set(fields)].join(',');
    const data = await this.request(metaRoutes.subscribe, path);
    if (!z.object({ success: z.literal(true) }).safeParse(data).success) throw new MetaError('unavailable');
    return true as const;
  }

  private checkPeer(id: string) {
    if (!decimal.test(id) || id === this.accountId) throw new MetaError('invalid');
  }

  private async conversationId(recipientId: string) {
    const unified = this.#origin === 'https://graph.facebook.com';
    const target = await this.request(
      metaRoutes.conversations,
      this.accountId +
        '/conversations?user_id=' +
        recipientId +
        (unified ? '&platform=instagram&fields=id,participants&limit=50' : ''),
    );
    let id: string | undefined;
    if (unified) {
      const rows = unifiedIndex.safeParse(target).data?.data;
      const matches = rows?.filter((r) => {
        const ids = pair.safeParse(r.participants).data?.data.map((p) => p.id);
        return ids?.includes(recipientId) && ids.includes(this.accountId);
      });
      if (matches?.length === 1 && rows?.filter((r) => r.id === matches[0].id).length === 1)
        id = matches[0].id;
    } else id = conversation.safeParse(target).data?.data[0].id;
    if (!id) throw new MetaError('unavailable');
    return id;
  }

  private directoryKey(recipientId: string) {
    return createHmac('sha256', this.#token)
      .update(JSON.stringify([this.#origin, this.#version, this.#appId, this.accountId, recipientId]))
      .digest('base64url');
  }

  // Resolve just the two-party directory entry while a customer reviews
  // the offer. No messages are fetched and this cannot trigger submission.
  async prepareBooking(recipientId: string, formId: string) {
    this.checkPeer(recipientId);
    const key = this.directoryKey(recipientId);
    const now = Date.now();
    const cached = bookingChats.get(key);
    const hint =
      cached && cached.until > now
        ? cached
        : { id: await this.conversationId(recipientId), until: now + bookingChatLifetime };
    if (!cached || cached.until <= now) {
      if (bookingChats.size >= bookingChatLimit) bookingChats.delete(bookingChats.keys().next().value!);
      bookingChats.set(key, hint);
    }
    if (process.env.HUGO_CLOUD === '1') {
      const { storeDirectoryHint } = await import('./meta-approval');
      await storeDirectoryHint(key, formId, hint.id, hint.until);
    }
  }

  async history(
    recipientId: string,
    submission?: { bookingApproval: string; formId?: string; turns?: number },
  ) {
    this.checkPeer(recipientId);
    if (!submission) return this.historyPage(recipientId, await this.conversationId(recipientId));
    const key = this.directoryKey(recipientId);
    const now = Date.now();
    const cached = bookingChats.get(key);
    const hit = cached && cached.until > now;
    try {
      let id = hit ? cached.id : undefined;
      if (!id && submission.formId && process.env.HUGO_CLOUD === '1') {
        const { readDirectoryHint } = await import('./meta-approval');
        id = mid.safeParse(await readDirectoryHint(key, submission.formId).catch(() => undefined)).data;
      }
      id ??= await this.conversationId(recipientId);
      // Each private form turn contributes a user message and a bot reply.
      // Request two extra entries and at least eight. Every source still has
      // to be present, unique, unchanged and signed at the point of use.
      const turns = submission.turns;
      const limit =
        turns && Number.isSafeInteger(turns) && turns > 0 ? Math.max(8, Math.min(20, turns * 2 + 2)) : 20;
      const messages = await this.historyPage(recipientId, id, limit);
      // A missing signed source can indicate replica lag or a replaced
      // conversation. Preserve the full page for reconciliation (e.g. STOP)
      // and let the existing draft and source checks reject the submission.
      if (!messages.some((m) => !m.self && m.id === submission.bookingApproval)) {
        bookingChats.delete(key);
      } else if (!hit) {
        bookingChats.delete(key);
        if (bookingChats.size >= bookingChatLimit) bookingChats.delete(bookingChats.keys().next().value!);
        bookingChats.set(key, { id, until: now + bookingChatLifetime });
      }
      return messages;
    } catch (error) {
      bookingChats.delete(key);
      throw error;
    }
  }

  // Always validate both participants on the entire returned page before
  // keeping only the newest messages, including on a directory cache hit.
  private async historyPage(recipientId: string, id: string, limit = 20) {
    // Unified Login includes a separate empty row after some phone numbers.
    // Ask only for presence of media and shares to distinguish actual content.
    const unified = this.#origin === 'https://graph.facebook.com';
    const extra = unified ? ',reply_to,attachments.limit(1){id},shares.limit(1){link}' : '';
    const fields = 'messages.limit(' + limit + '){id,created_time,from,to,message' + extra + '}';
    const data = await this.request(
      metaRoutes.conversation,
      encodeURIComponent(id) + '?fields=' + encodeURIComponent(fields),
    );
    const chat = history.safeParse(data).data;
    if (!chat || chat.id !== id) throw new MetaError('unavailable');
    const seen = new Set<string>();
    return chat.messages.data
      .map((m) => {
        const self = m.from.id === this.accountId;
        const at = Date.parse(m.created_time);
        if (
          (!self && m.from.id !== recipientId) ||
          m.to.data[0].id !== (self ? recipientId : this.accountId) ||
          seen.has(m.id) ||
          !Number.isFinite(at)
        )
          throw new MetaError('unavailable');
        seen.add(m.id);
        return {
          id: m.id,
          at: new Date(at).toISOString(),
          text: historyText(m.message ?? '', self),
          // Check the raw field. Redacted text, unknown payloads and actual
          // attachments must never look like a phone preview.
          ...(unified &&
            !self &&
            m.message === '' &&
            !m.reply_to &&
            m.attachments == null &&
            m.shares == null && { emptyItem: true as const }),
          self,
          ...(m.reply_to && { replyTo: m.reply_to.mid }),
        };
      })
      .reverse()
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-20);
  }

  // A sender action carries no conversation text and returns no message ID.
  async typing(recipientId: string, lastInboundAt: Date, active: boolean, current = () => true) {
    this.checkPeer(recipientId);
    const withinWindow = () => {
      const age = Date.now() - lastInboundAt?.getTime();
      if (!(age >= 0 && age < metaWindowMs) || !current()) throw new MetaError('window');
    };
    withinWindow();
    await this.request(
      metaRoutes.typing,
      this.accountId + '/messages',
      { recipient: { id: recipientId }, sender_action: active ? 'typing_on' : 'typing_off' },
      withinWindow,
    );
  }

  // Every physical send uses the same metered route. Check the private
  // message window both before admission and immediately before HTTP.
  private async sendMessage(recipientId: string, lastInboundAt: Date, message: object, replyTo?: string) {
    this.checkPeer(recipientId);
    const since = lastInboundAt?.getTime();
    const withinWindow = () => {
      const age = Date.now() - since;
      if (!(age >= 0 && age < metaWindowMs)) throw new MetaError('window');
    };
    withinWindow();
    const data = await this.request(
      metaRoutes.send,
      this.accountId + '/messages',
      { recipient: { id: recipientId }, message, ...(replyTo && { reply_to: { mid: replyTo } }) },
      withinWindow,
    );
    const result = receipt.safeParse(data).data;
    if (!result || result.recipient_id !== recipientId) throw new MetaError('unavailable');
    return { id: result.message_id };
  }

  // A short-lived Hugo-rendered PNG only. Never let a merchant or a model
  // choose the fetch destination. No reusable media, caption or fallback URL.
  async sendPhoto(recipientId: string, image: string, lastInboundAt: Date) {
    const prefix = publicOrigin() + '/api/hugo-confirmation/';
    if (
      typeof image !== 'string' ||
      !image.startsWith(prefix) ||
      !/^[\w-]{43}\.png$/.test(image.slice(prefix.length))
    )
      throw new MetaError('invalid');
    return this.sendMessage(recipientId, lastInboundAt, {
      attachment: { type: 'image', payload: { url: image } },
    });
  }

  async send(
    recipientId: string,
    text: string,
    replyTo: string | undefined,
    lastInboundAt: Date,
    setupToken?: string,
    plainSetupLink = false,
    payUrl?: string,
  ) {
    if (!fitsMetaText(text) || (replyTo !== undefined && !mid.safeParse(replyTo).success))
      throw new MetaError('invalid');
    if (payUrl !== undefined) {
      // Only a server-issued offer can request this template. Never turn
      // model-written links into trusted payment buttons.
      if (
        setupToken !== undefined ||
        plainSetupLink ||
        replyTo !== undefined ||
        !/^https:\/\/buy\.stripe\.com\/[a-zA-Z0-9]{8,128}\?client_reference_id=[\w-]{43}$/.test(payUrl) ||
        !fitsMetaText(text + '\n' + payUrl)
      )
        throw new MetaError('invalid');
      try {
        return await this.sendMessage(recipientId, lastInboundAt, {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text,
              buttons: [{ type: 'web_url', title: 'Pay securely', url: payUrl }],
            },
          },
        });
      } catch (error) {
        if (!(error instanceof ButtonRejected)) throw error;
        return this.sendMessage(recipientId, lastInboundAt, { text: text + '\n' + payUrl });
      }
    }
    if (setupToken !== undefined || plainSetupLink) {
      if (
        !setupToken ||
        (text !== metaWelcome && text !== setupInfo && text !== receiptInvite && text !== reminderInvite) ||
        replyTo !== undefined
      )
        throw new MetaError('invalid');
      const { plain, buttons } = setupMessages(setupToken, text);
      // Instagram Web does not render button templates. A typed request for
      // a setup link goes straight to the same private URL in plain text.
      try {
        return await this.sendMessage(recipientId, lastInboundAt, plainSetupLink ? plain : buttons);
      } catch (error) {
        if (plainSetupLink || !(error instanceof ButtonRejected)) throw error;
        return this.sendMessage(recipientId, lastInboundAt, plain);
      }
    }
    return this.sendMessage(recipientId, lastInboundAt, { text }, replyTo);
  }
}
