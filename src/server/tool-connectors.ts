import { createHash } from 'node:crypto';
import { z } from 'zod';
import { connectorEnv } from './connector-config';

const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !!s.trim() && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s));
const requestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('email'),
    to: z.email().max(254),
    subject: line(240),
    body: z
      .string()
      .max(12000)
      .refine((s) => !!s.trim() && !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)),
  }),
  z.strictObject({
    kind: z.literal('calendar'),
    title: line(250),
    startsAt: z.iso.datetime({ offset: true }),
    durationMinutes: z.number().int().min(1).max(1440),
    timeZone: z
      .string()
      .max(80)
      .regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/)
      .refine((timeZone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone });
          return true;
        } catch {
          return false;
        }
      }),
  }),
  z.strictObject({ kind: z.literal('task'), title: line(250) }),
]);
export type ToolRequest = z.infer<typeof requestSchema>;
type Kind = ToolRequest['kind'];
type Outcome = { status: 'done' | 'unavailable' | 'unknown'; url?: string };

const base = 'https://backend.composio.dev/api/v3';
const google = {
  email: { slug: 'gmail', endpoint: 'https://gmail.googleapis.com/gmail/v1/users/me/drafts' },
  calendar: {
    slug: 'googlecalendar',
    endpoint: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
  },
  task: { slug: 'googletasks', endpoint: 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks' },
} as const;

function digest(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
function configuration(kind: Kind) {
  if (!Object.hasOwn(google, kind)) return;
  const { slug, endpoint } = google[kind];
  const env = connectorEnv();
  const key = env.COMPOSIO_API_KEY;
  const owner = env.IGBOT_COMPOSIO_USER_ID;
  const account = env['IGBOT_' + slug.toUpperCase() + '_ACCOUNT_ID'];
  if (
    !key ||
    !/^[!-~]{1,512}$/.test(key) ||
    !owner ||
    !/^[\w.:@-]{1,128}$/.test(owner) ||
    !account ||
    !/^ca_[\w-]{1,128}$/.test(account)
  )
    return;
  return { key, owner, account, slug, endpoint, binding: digest('connector-v2', slug, owner, account, key) };
}
export function toolBinding(kind: Kind) {
  return configuration(kind)?.binding;
}
export function toolAvailable(kind: Kind) {
  return !!configuration(kind);
}

const accountSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  toolkit: z.object({ slug: z.string() }),
  status: z.literal('ACTIVE'),
  is_disabled: z.literal(false),
  auth_config: z.object({ is_disabled: z.literal(false).optional() }).optional(),
  experimental: z.object({ account_type: z.literal('PRIVATE').optional() }).optional(),
});
const identifier = z.string().regex(/^[\w-]{1,512}$/);
const receipt = z.object({
  status: z.union([z.literal(200), z.literal(201)]),
  data: z.object({ id: identifier, error: z.null().optional() }).passthrough(),
  error: z.null().optional(),
  successful: z.literal(true).optional(),
});

async function api(key: string, path: string, body?: object) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.headers.get('content-type')?.match(/^application\/json\b/i)) throw Error();
  return response.json();
}

// RFC 2047 encoded words must each fit on one line. Preserve Unicode characters across folds.
function subject(value: string) {
  const parts: string[] = [];
  let chunk = '';
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch) > 42) {
      parts.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  return [...parts, chunk].map((s) => '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?=').join('\r\n ');
}
function payload(req: ToolRequest, id: string) {
  if (req.kind === 'email') {
    const mime = [
      'To: ' + req.to,
      'Subject: ' + subject(req.subject),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(req.body.replace(/\n/g, '\r\n'))
        .toString('base64')
        .match(/.{1,76}/g)!
        .join('\r\n'),
    ].join('\r\n');
    return { message: { raw: Buffer.from(mime).toString('base64url') } };
  }
  if (req.kind === 'task') return { title: req.title };
  const start = Date.parse(req.startsAt);
  const time = (at: number) => ({ dateTime: new Date(at).toISOString(), timeZone: req.timeZone });
  return {
    id,
    summary: req.title,
    visibility: 'private',
    start: time(start),
    end: time(start + 60000 * req.durationMinutes),
  };
}

function verified(raw: unknown, req: ToolRequest, id: string) {
  const { data } = receipt.parse(raw);
  if (req.kind === 'email')
    return z
      .object({
        id: identifier,
        labelIds: z.array(z.literal('DRAFT')).length(1).optional(),
      })
      .safeParse(data.message).success;
  if (req.kind === 'task')
    return data.kind === 'tasks#task' && data.status === 'needsAction' && data.title === req.title;
  const start = Date.parse(req.startsAt);
  const when = z.object({ dateTime: z.iso.datetime({ offset: true }) });
  return (
    data.kind === 'calendar#event' &&
    data.id === id &&
    data.status === 'confirmed' &&
    data.summary === req.title &&
    data.visibility === 'private' &&
    Date.parse(when.parse(data.start).dateTime) === start &&
    Date.parse(when.parse(data.end).dateTime) === start + 60000 * req.durationMinutes
  );
}

// The dashboard must claim this specific action once before calling. After dispatch,
// losing the receipt means unknown, including a timeout or non-2xx response.
export async function executeTool(request: ToolRequest, id: string, binding?: string): Promise<Outcome> {
  let attempted = false;
  try {
    const req = requestSchema.parse(request);
    const config = configuration(req.kind);
    if (!config || (binding !== undefined && binding !== config.binding) || !/^[\w.:-]{1,160}$/.test(id))
      return { status: 'unavailable' };
    const { key, account, slug, owner, endpoint } = config;
    const live = accountSchema.parse(await api(key, '/connected_accounts/' + account));
    if (
      live.id !== account ||
      live.user_id !== owner ||
      live.toolkit.slug !== slug ||
      toolBinding(req.kind) !== config.binding
    )
      return { status: 'unavailable' };
    const eventId = digest('event-v1', config.binding, id);
    const args = {
      connected_account_id: account,
      user_id: owner,
      method: 'POST',
      endpoint,
      body: payload(req, eventId),
    };
    attempted = true;
    const result = await api(key, '/tools/execute/proxy', args);
    return { status: verified(result, req, eventId) ? 'done' : 'unknown' };
  } catch {
    return { status: attempted ? 'unknown' : 'unavailable' };
  }
}
