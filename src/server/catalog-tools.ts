import { createHash } from 'node:crypto';
import { z } from 'zod';
import { connectorEnv } from './connector-config';
import { privateDetails } from './action-intent';

const alias = z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/);
const line = z
  .string()
  .min(1)
  .max(360)
  .refine(
    (s) =>
      s === s.trim() &&
      !/[|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?:https?|file|data|javascript):|www\.|<[^>]*>/iu.test(s) &&
      !privateDetails(s),
  );
const requestSchema = z.strictObject({
  kind: z.literal('catalog'),
  alias,
  values: z.array(line).min(1).max(6),
});
export type CatalogRequest = z.infer<typeof requestSchema>;
type Outcome = { status: 'done' | 'unknown' | 'unavailable' };

// Allow text creation across toolkits, never arbitrary URLs, IDs or API
// operations chosen by a message. Destinations only come from the operator.
const textField =
  /^(?:title|summary|subject|body|name|description|desc|content|text|notes?|details|task_name|task_title|note_text|plain_text)$/;
const destination =
  /^(?:idList|(?:project|board|section|list|team|folder|space|parent|page|parent_page|database|notebook|workspace|bucket|group|organization|task_list)(?:_id|Id))$/;
const create =
  /^(?:CREATE|ADD)_(?:(?:A|AN|NEW)_)?(?:NOTE|TASK|TODO|TODO_ITEM|CARD|LIST_ITEM|CHECKLIST_ITEM|ISSUE|PAGE)$/;
const restricted =
  /(?:browser|shell|terminal|codeexec|runner|sandbox|proxy|webhook|composio|stripe|payments?|checkout|billing|credit|booking|reservation|opentable|duffel|airbnb|flights?|travel|bank|cardissuing|shopify|paypal|workflow|automation|cloudrun|cloudtasks|awsecs|aws_)/;
const specification = z
  .strictObject({
    toolkit: z.string().regex(/^[a-z][a-z0-9_]{1,46}$/),
    account: z.string().regex(/^ca_[\w-]{1,128}$/),
    slug: z.string().regex(/^[A-Z][A-Z0-9_]{1,100}$/),
    version: z.string().regex(/^20\d{6}_\d{2}$/),
    args: z
      .array(
        z.strictObject({
          name: z.string().regex(textField),
          description: z.string().regex(/^[\p{L}\d][\p{L}\d ._-]{0,36}$/u),
        }),
      )
      .min(1)
      .max(6),
    fixed: z.record(z.string().regex(destination), z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).default({}),
  })
  .refine((s) => {
    const prefix = s.toolkit.toUpperCase() + '_';
    return (
      !restricted.test(s.toolkit) &&
      s.slug.startsWith(prefix) &&
      create.test(s.slug.slice(prefix.length)) &&
      new Set(s.args.map((a) => a.name)).size === s.args.length &&
      Object.keys(s.fixed).length <= 4
    );
  });
type Spec = z.infer<typeof specification>;

function configuration() {
  const env = connectorEnv();
  const key = env.COMPOSIO_API_KEY;
  const owner = env.IGBOT_COMPOSIO_USER_ID;
  const raw = env.IGBOT_COMPOSIO_ACTIONS;
  if (
    !raw ||
    raw.length > 65536 ||
    !key ||
    !/^[!-~]{1,512}$/.test(key) ||
    !owner ||
    !/^[\w.:@-]{1,128}$/.test(owner)
  )
    return;
  try {
    const entries = Object.entries(z.record(alias, specification).parse(JSON.parse(raw)));
    if (entries.length > 64) return;
    return { key, owner, specs: new Map(entries) };
  } catch {
    return;
  }
}

export function catalogNames(): string[] {
  return [...(configuration()?.specs.keys() ?? [])].sort();
}

function resolve(request: CatalogRequest) {
  const config = configuration();
  const parsed = requestSchema.safeParse(request);
  if (!config || !parsed.success) return;
  const { alias, values } = parsed.data;
  const spec = config.specs.get(alias);
  if (!spec || values.length !== spec.args.length || values.join(' | ').length > 800) return;
  const fields = { ...spec.fixed, ...Object.fromEntries(spec.args.map(({ name }, i) => [name, values[i]])) };
  const binding = createHash('sha256')
    .update(JSON.stringify(['catalog-2', config.owner, config.key, spec, alias, fields]))
    .digest('hex');
  const summary = [
    spec.slug + ' (' + spec.version + ')',
    'Account ' + spec.account,
    ...Object.entries(fields).map(([key, value]) => key + ' = ' + JSON.stringify(value)),
  ].join('\n');
  return { owner: config.owner, key: config.key, spec, fields, binding, summary };
}

export function catalogBinding(request: CatalogRequest): string | undefined {
  return resolve(request)?.binding;
}

type Preview = { request: CatalogRequest; binding: string; summary: string };
export function parseCatalog(text: string): Preview | string | undefined {
  const cmd = text.trim();
  const match =
    /^use +([a-z][\w-]*) *: *(.*)$/is.exec(cmd) ?? /^\/app +([a-z][\w-]*)(?: +(.*))?$/is.exec(cmd);
  if (!match && !/^\/apps?(?:\s|$)/i.test(cmd)) return;
  const name = match?.[1].toLowerCase();
  const spec = name && configuration()?.specs.get(name);
  if (!name || !spec) {
    const names = catalogNames();
    if (!names.length) return 'no extra apps are connected here yet';
    const visible = names.slice(0, 24).join(', ');
    return 'you can use ' + visible + (names.length > 24 ? ' and more' : '') + '. try /app ' + names[0];
  }
  const values = (match?.[2] ?? '').split('|').map((s) => s.trim());
  if (values.length !== spec.args.length || values.some((s) => !s))
    return 'try /app ' + name + ' ' + spec.args.map((a) => a.description).join(' | ');
  const request: CatalogRequest = { kind: 'catalog', alias: name, values };
  const ready = resolve(request);
  if (!ready || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))
    return 'use short, plain text without links, payment or contact details';
  return { request, binding: ready.binding, summary: ready.summary };
}

const accountResponse = z.object({
  id: z.string(),
  user_id: z.string(),
  toolkit: z.object({ slug: z.string() }),
  status: z.literal('ACTIVE'),
  is_disabled: z.literal(false),
  auth_config: z.object({ is_disabled: z.literal(false).optional() }).optional(),
  experimental: z.object({ account_type: z.literal('PRIVATE').optional() }).optional(),
});
const metadata = z.object({
  toolkit: z.object({ slug: z.string() }),
  slug: z.string(),
  version: z.string(),
  no_auth: z.literal(false).optional(),
  is_deprecated: z.literal(false).optional(),
  input_parameters: z.record(z.string(), z.unknown()),
});
const fieldSchema = z.object({
  type: z.literal('string').optional(),
  required: z.boolean().optional(),
  anyOf: z.array(z.object({ type: z.enum(['string', 'null']) })).optional(),
  enum: z.array(z.string()).optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
});
function accepts(raw: unknown, spec: Spec, fields: Record<string, string>) {
  const tool = metadata.parse(raw);
  if (tool.slug !== spec.slug || tool.toolkit.slug !== spec.toolkit || tool.version !== spec.version)
    return false;
  const params = tool.input_parameters;
  const schema = params.properties !== undefined;
  const props = schema ? z.record(z.string(), z.unknown()).parse(params.properties) : params;
  const required = schema
    ? z.array(z.string()).parse(params.required ?? [])
    : Object.keys(props).filter((k) => (props[k] as { required?: boolean })?.required);
  if (required.some((key) => !Object.hasOwn(fields, key))) return false;
  for (const [name, value] of Object.entries(fields)) {
    const f = fieldSchema.parse(props[name]);
    if (!f.type && !f.anyOf?.some((x) => x.type === 'string')) return false;
    if (f.enum && !f.enum.includes(value)) return false;
    if (value.length < (f.minLength ?? 0) || value.length > (f.maxLength ?? Infinity)) return false;
  }
  return true;
}

async function api(key: string, path: string, body?: object) {
  const res = await fetch('https://backend.composio.dev/api/v3/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok || !/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) throw Error();
  return res.json() as Promise<unknown>;
}
const receipt = z.object({
  successful: z.literal(true),
  error: z.null().optional(),
  data: z.object({
    id: z.union([z.string().regex(/^[\w-]{1,256}$/), z.number().int().positive()]),
    error: z.null().optional(),
    success: z.literal(true).optional(),
    status: z
      .string()
      .refine((s) => !/error|fail|reject|queue|pending|cancel|denied/i.test(s))
      .optional(),
  }),
});

// The dashboard persists a one-time claim before dispatch. This bounded
// worker guard also catches accidental direct re-entry after a lost receipt.
const inFlight = new Set<string>();
const dispatched = new Set<string>();
export async function executeCatalog(request: CatalogRequest, binding: string, id: string): Promise<Outcome> {
  const ready = resolve(request);
  if (
    !ready ||
    ready.binding !== binding ||
    !/^[\w.:-]{1,160}$/.test(id) ||
    inFlight.has(id) ||
    dispatched.has(id)
  )
    return { status: 'unavailable' };
  const { spec, key, owner, fields } = ready;
  inFlight.add(id);
  let sent = false;
  try {
    if (!accepts(await api(key, 'tools/' + spec.slug + '?version=' + spec.version), spec, fields))
      return { status: 'unavailable' };
    const live = accountResponse.parse(await api(key, 'connected_accounts/' + spec.account));
    if (
      live.id !== spec.account ||
      live.user_id !== owner ||
      live.toolkit.slug !== spec.toolkit ||
      catalogBinding(request) !== binding
    )
      return { status: 'unavailable' };
    sent = true;
    dispatched.add(id);
    if (dispatched.size > 1024) dispatched.delete(dispatched.values().next().value!);
    const result = await api(key, 'tools/execute/' + spec.slug, {
      user_id: owner,
      connected_account_id: spec.account,
      version: spec.version,
      arguments: fields,
    });
    return { status: receipt.safeParse(result).success ? 'done' : 'unknown' };
  } catch {
    return { status: sent ? 'unknown' : 'unavailable' };
  } finally {
    inFlight.delete(id);
  }
}
