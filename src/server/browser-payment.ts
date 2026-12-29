import { isDeepStrictEqual } from 'node:util';
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type { Browser, Page } from 'playwright';
import { z } from 'zod';
import { publicHost } from './computer-request';
import { suspicious } from './hugo-safety';
import { documentHtml } from './public-document';

const mode = z.enum(['sandbox', 'live']);
const currency = z.enum(['CAD', 'USD']);
const display = z
  .string()
  .min(2)
  .max(115)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} '&(),.+×-]+$/u)
  .refine(
    (s) =>
      s.trim() === s &&
      !suspicious(s) &&
      !/\d{6}|\.[a-z]|\b(?:otp|password|confirm|subscription|renewal|membership|deposit|recurring|gift card|tip|donation|installment|trial|balance transfer)\b/i.test(
        s,
      ),
  );
const policy = z.strictObject({
  origin: z.string().refine((value) => {
    const u = URL.parse(value);
    return !!u && u.protocol === 'https:' && !u.port && u.origin === value && publicHost(u.hostname);
  }),
  prefix: z
    .string()
    .max(150)
    .regex(/^\/(?:[A-Za-z0-9_-]+\/)+$/),
  merchant: display,
  currency,
  mode,
});
const identifier = z.string().regex(/^[A-Za-z0-9_-]{6,90}$/);
const offerSchema = z.strictObject({
  url: z.string().max(400),
  merchant: display,
  description: display,
  amountCents: z.int().positive(),
  currency,
  mode,
  orderId: identifier,
  expiresAt: z.iso.datetime({ offset: true }),
});
export type PaymentOffer = z.infer<typeof offerSchema>;
export type PaymentCard = { number: string; cvc: string; expMonth: string; expYear: string };
export type PaymentResult =
  { status: 'verified'; reference: string } | { status: 'stopped' | 'uncertain' | 'handoff' | 'failed' };
type Approval = { actionId: string; claim: () => Promise<boolean>; current: () => Promise<boolean> };

function settings() {
  const e = process.env;
  const env = mode.safeParse(e.HUGO_PAYMENT_MODE);
  if (
    !env.success ||
    e.HUGO_WEB_ENABLED !== '1' ||
    e.HUGO_WEB_AGENT !== '1' ||
    e.HUGO_CONCIERGE !== '1' ||
    e.HUGO_LINK_CHECKOUT === '0' ||
    e.DEBUG ||
    e.NODE_DEBUG ||
    e.PWDEBUG ||
    e.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
    (env.data === 'live' ? e.HUGO_PAYMENT_LIVE !== '1' : e.HUGO_PAYMENT_LIVE === '1')
  )
    return;
  const {
    EVERVAULT_TEAM_ID: teamId,
    EVERVAULT_APP_ID: appId,
    EVERVAULT_API_KEY: key,
    EVERVAULT_CA_CERTIFICATE_ID: ca,
    BROWSERBASE_PROJECT_ID: projectId,
    BROWSERBASE_API_KEY: browserKey,
  } = e;
  const relay = e.HUGO_PAYMENT_RELAY ?? 'browserbase';
  if (relay !== 'server' && relay !== 'browserbase') return;
  const cap = e.HUGO_PAYMENT_LIMIT_CENTS ?? '2500';
  if (
    !teamId ||
    !/^team_[\w-]{4,100}$/.test(teamId) ||
    !appId ||
    !/^app_[\w-]{4,100}$/.test(appId) ||
    (relay === 'browserbase' && (!ca || !identifier.safeParse(ca).success)) ||
    !projectId ||
    !z.uuid().safeParse(projectId).success ||
    !key ||
    !browserKey ||
    ![key, browserKey].every((k) => /^[!-~]{16,512}$/.test(k)) ||
    !/^[1-9]\d{0,5}$/.test(cap)
  )
    return;
  try {
    const merchants = z
      .array(policy)
      .min(1)
      .max(100)
      .parse(JSON.parse(e.HUGO_PAYMENT_MERCHANTS ?? ''));
    if (merchants.some((m) => m.mode !== env.data)) return;
    return {
      teamId,
      appId,
      relay,
      mode: env.data,
      ca,
      projectId,
      key,
      browserKey,
      merchants,
      cap: Number(cap),
    };
  } catch {
    return;
  }
}
type Settings = NonNullable<ReturnType<typeof settings>>;

export function paymentSetup() {
  const config = settings();
  if (config) return { teamId: config.teamId, appId: config.appId, mode: config.mode };
}

function target(url: string, config: Settings) {
  const matches = config.merchants.filter(
    (m) =>
      url.startsWith(m.origin + m.prefix) &&
      identifier.safeParse(url.slice((m.origin + m.prefix).length)).success,
  );
  if (matches.length === 1) return matches[0];
}
export function paymentCandidate(url: string): boolean {
  const config = settings();
  return !!config && !!target(url, config);
}

const billing = ['cc-number', 'cc-csc', 'cc-exp-month', 'cc-exp-year'];
const hidden = ['order_id', 'amount_cents', 'currency', 'description', 'expires_at', 'mode'];

// Only reviewed merchant contracts are eligible. Parse the merchant's native
// form as data. Unknown controls, extra terms and scripted flows require handoff.
function parseQuote(url: string, html: string, config: Settings) {
  const merchant = target(url, config);
  if (!merchant || Buffer.byteLength(html) > 96 * 1024) return;
  const doc = parse(html, {
    onParseError(e) {
      if (e.code === 'duplicate-attribute') throw Error();
    },
  });
  const fields: Record<string, string> = Object.create(null);
  const cards: Record<string, string> = Object.create(null);
  const names = new Set<string>();
  let forms = 0,
    buttons = 0;
  function visit(node: Tree.ChildNode, inside = false, depth = 0) {
    if (depth > 48) throw Error();
    if (!('tagName' in node)) return;
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value;
    if (
      !/^(?:html|head|body|main|article|section|h[1-6]|title|meta|p|span|b|strong|small|br|div|label|form|input|button)$/.test(
        node.tagName,
      ) ||
      node.attrs.some((a) =>
        /^(?:on|form|inert|disabled|style|target|http-equiv|readonly|src|href)/.test(a.name),
      )
    )
      throw Error();
    if (node.tagName === 'form') {
      const action = attr('action');
      if (
        ++forms !== 1 ||
        attr('method')?.toLowerCase() !== 'post' ||
        ![url, new URL(url).pathname].includes(action ?? '') ||
        (attr('enctype') ?? 'application/x-www-form-urlencoded') !== 'application/x-www-form-urlencoded'
      )
        throw Error();
      inside = true;
    }
    if (
      node.tagName === 'button' &&
      (!inside || ++buttons !== 1 || attr('name') || attr('type') !== 'submit')
    )
      throw Error();
    if (node.tagName === 'input') {
      const name = attr('name') ?? '',
        type = attr('type') ?? 'text',
        auto = attr('autocomplete') ?? '';
      if (!inside || !/^\w{1,42}$/.test(name) || names.has(name)) throw Error();
      names.add(name);
      if (type === 'hidden' && hidden.includes(name)) fields[name] = attr('value') ?? '';
      else if (
        billing.includes(auto) &&
        !cards[auto] &&
        ['text', 'tel', 'password'].includes(type) &&
        !attr('value') &&
        !hidden.includes(name)
      )
        cards[auto] = name;
      else throw Error();
    }
    for (const child of node.childNodes) visit(child, inside, depth + 1);
  }
  doc.childNodes.forEach((node) => visit(node));
  if (
    forms !== 1 ||
    buttons !== 1 ||
    !billing.every((k) => cards[k]) ||
    !hidden.every((k) => fields[k]) ||
    !/^[1-9]\d{0,5}$/.test(fields.amount_cents) ||
    Number(fields.amount_cents) > config.cap ||
    fields.mode !== merchant.mode ||
    fields.currency !== merchant.currency ||
    url !== merchant.origin + merchant.prefix + fields.order_id
  )
    return;
  const offer = offerSchema.parse({
    url,
    merchant: merchant.merchant,
    mode: fields.mode,
    description: fields.description,
    amountCents: Number(fields.amount_cents),
    currency: fields.currency,
    orderId: fields.order_id,
    expiresAt: fields.expires_at,
  });
  const remaining = Date.parse(offer.expiresAt) - Date.now();
  if (remaining <= 0 || remaining > 3600000) return;
  return { offer, fields, cards };
}

async function quote(url: string, config: Settings) {
  if (!target(url, config)) return;
  return parseQuote(url, await documentHtml(new URL(url), undefined, AbortSignal.timeout(4500)), config);
}
export async function readPaymentOffer(url: string): Promise<PaymentOffer | undefined> {
  try {
    const config = settings();
    return config ? (await quote(url, config))?.offer : undefined;
  } catch {
    return;
  }
}

const encrypted = z
  .string()
  .min(70)
  .max(4096)
  .regex(/^ev:(?:debug:)?[A-Za-z0-9+/=_-]{3,24}:(?:number:|string:)?(?:[A-Za-z0-9+/=_-]{8,}:){3}\$$/);
// Sandbox apps encrypt normally with separate app keys. Never accept SDK
// debug data. Validate before consuming an invitation or reserving a job.
export const cardInput = z
  .strictObject({
    number: encrypted,
    cvc: encrypted,
    expMonth: z.string().regex(/^(?:0?[1-9]|1[012])$/),
    expYear: z.string().regex(/^(?:20)?\d\d$/),
  })
  .refine((card) => {
    const year = 2000 + Number(card.expYear.slice(-2));
    return (
      card.number !== card.cvc &&
      ![card.number, card.cvc].some((v) => v.startsWith('ev:debug:')) &&
      Date.UTC(year, Number(card.expMonth), 1) > Date.now() &&
      year <= new Date().getUTCFullYear() + 30
    );
  })
  .transform((card) => ({
    ...card,
    expMonth: card.expMonth.padStart(2, '0'),
    expYear: '20' + card.expYear.slice(-2),
  }));

const tokenResponse = z.object({
  data: z.tuple([
    z.object({ id: z.string(), category: z.string(), value: z.string() }),
    z.object({ id: z.string(), category: z.string(), value: z.string() }),
  ]),
  proxyConfiguration: z.object({
    hostname: z.enum(['us-va.browser.relay.evervault.app', 'eu-ie.browser.relay.evervault.app']),
    port: z.literal(443),
    username: z.string().regex(/^[!-~]{1,200}$/),
    password: z.string().regex(/^[!-~]{16,32768}$/),
  }),
});
async function json(url: string, headers: Record<string, string>, body: unknown, timeout = 6000) {
  const response = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw Error();
  }
  return response.json();
}

async function mint(url: URL, card: PaymentCard, id: string, c: Settings) {
  const data = [
    { id: id + '-pan', category: 'card.number', value: card.number },
    { id: id + '-cvc', category: 'card.cvv', value: card.cvc },
  ];
  const out = tokenResponse.parse(
    await json(
      'https://api.evervault.com/browser-tokens',
      {
        Authorization: 'Basic ' + Buffer.from(c.appId + ':' + c.key).toString('base64'),
      },
      { data, ttl: 60, permissions: [{ action: 'decrypt', target: url.hostname, path: url.pathname }] },
    ),
  );
  const [number, cvc] = data.map(
    (d) => out.data.find((v) => v.id === d.id && v.category === d.category)?.value,
  );
  if (!number || !cvc || !/^\d{12,19}$/.test(number) || !/^\d{3,4}$/.test(cvc)) throw Error();
  return { proxy: out.proxyConfiguration, values: [number, cvc, card.expMonth, card.expYear] };
}
const sessions = 'https://api.browserbase.com/v1/sessions';

async function session(
  c: Settings,
  host: string,
  proxy: z.infer<typeof tokenResponse>['proxyConfiguration'],
  run: (page: Page) => Promise<PaymentResult>,
) {
  const headers = { 'X-BB-API-Key': c.browserKey };
  const projectId = c.projectId;
  let id: string | undefined, browser: Browser | undefined;
  try {
    const created = await json(sessions, headers, {
      projectId,
      timeout: 60,
      keepAlive: false,
      region: 'us-west-2',
      ...(c.relay === 'server'
        ? { proxies: false }
        : {
            proxies: [
              {
                type: 'external',
                server: 'https://' + proxy.hostname + ':443',
                username: proxy.username,
                password: proxy.password,
              },
            ],
            proxySettings: { caCertificates: [c.ca] },
          }),
      browserSettings: {
        allowedDomains: [host],
        recordSession: false,
        logSession: false,
        solveCaptchas: false,
        verified: false,
        ignoreCertificateErrors: false,
      },
    });
    if (created?.projectId !== projectId) throw Error();
    id = z.uuid().parse(created.id);
    const socket = new URL(created.connectUrl);
    if (
      !['PENDING', 'RUNNING'].includes(created.status) ||
      created.keepAlive !== false ||
      created.region !== 'us-west-2' ||
      socket.protocol !== 'wss:' ||
      socket.username ||
      socket.password ||
      socket.port ||
      socket.hash ||
      ![
        'connect.browserbase.com',
        'connect.us-west-2.browserbase.com',
        'connect.usw2.browserbase.com',
      ].includes(socket.hostname) ||
      !['/', '/v1/sessions/' + id].includes(socket.pathname) ||
      (!socket.searchParams.has('signingKey') &&
        !socket.searchParams.has('sessionId') &&
        socket.pathname === '/') ||
      socket.searchParams.getAll('sessionId').some((value) => value !== id)
    )
      throw Error();
    const { chromium } = await import('playwright');
    browser = await chromium.connectOverCDP(socket.href, { timeout: 6500 });
    const page = await browser.newPage({
      serviceWorkers: 'block',
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
    });
    page.setDefaultTimeout(4500);
    return await run(page);
  } finally {
    await Promise.allSettled([
      browser?.close(),
      id
        ? fetch(sessions + '/' + id, {
            method: 'POST',
            cache: 'no-store',
            redirect: 'error',
            credentials: 'omit',
            signal: AbortSignal.timeout(2500),
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, status: 'REQUEST_RELEASE' }),
          }).then((r) => r.body?.cancel())
        : undefined,
    ]);
  }
}

const receipt = z.object({
  status: z.literal('paid'),
  order_id: identifier,
  currency,
  mode,
  amount_cents: z.int().positive(),
  reference: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{5,55}$/)
    .refine((s) => !/[0-9]{10}/.test(s)),
});

// With a separate order relay the browser never gets proxy credentials.
// Forward only the authorized POST. Validate the public proxy normally,
// then trust only Evervault's published CA inside this single TLS tunnel.
// https://ca.evervault.com, expires February 2032. No redirect or direct fallback.
async function forwardOrder(
  proxy: z.infer<typeof tokenResponse>['proxyConfiguration'],
  endpoint: URL,
  text: string,
  actionId: string,
) {
  const [{ default: client }, { default: ca }] = await Promise.all([
    import('undici'),
    import('./evervault-ca.json', { with: { type: 'json' } }),
  ]);
  const dispatcher = new client.ProxyAgent({
    uri: 'https://' + proxy.hostname + ':443',
    token: 'Basic ' + Buffer.from(proxy.username + ':' + proxy.password).toString('base64'),
    proxyTls: { rejectUnauthorized: true },
    requestTls: { ca, rejectUnauthorized: true },
    maxResponseSize: 16384,
  });
  try {
    const response = await client.request(endpoint, {
      dispatcher,
      method: 'POST',
      body: text,
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'Idempotency-Key': actionId,
        Accept: 'application/json',
      },
    });
    if (
      response.statusCode < 200 ||
      response.statusCode >= 300 ||
      !/^application\/json\b/i.test(String(response.headers['content-type']))
    )
      throw Error();
    return receipt.parse(await response.body.json());
  } finally {
    await dispatcher.destroy();
  }
}

// Reconstruct the exact allowed native fields in a script-free document. No
// external scripts, cookies, analytics, or original merchant code can run.
function paymentPage(fields: Record<string, string>, cards: Record<string, string>) {
  const controls =
    Object.keys(fields)
      .map((name) => '<input type="hidden" name="' + name + '">')
      .join('') +
    billing.map((code) => '<input type="text" autocomplete="off" name="' + cards[code] + '">').join('');
  return '<!doctype html><form method="post">' + controls + '</form>';
}

function verifyReceipt(data: unknown, offer: PaymentOffer): PaymentResult {
  const r = receipt.safeParse(data).data;
  if (
    !r ||
    r.order_id !== offer.orderId ||
    r.mode !== offer.mode ||
    r.amount_cents !== offer.amountCents ||
    r.currency !== offer.currency
  )
    return { status: 'uncertain' };
  return { status: 'verified', reference: r.reference };
}

export async function payWithBrowser(
  raw: PaymentOffer,
  input: PaymentCard,
  approval: Approval,
): Promise<PaymentResult> {
  let sent = false;
  let serverReceipt: Promise<PaymentResult> | undefined;
  try {
    const c = settings(),
      offer = offerSchema.parse(raw);
    if (
      !c ||
      !target(offer.url, c) ||
      Date.parse(offer.expiresAt) <= Date.now() ||
      !z.uuid().safeParse(approval.actionId).success
    )
      return { status: 'stopped' };
    const card = cardInput.parse(input);
    const current = async () =>
      Date.parse(offer.expiresAt) > Date.now() &&
      isDeepStrictEqual(settings(), c) &&
      (await approval.current());
    if (!(await current())) return { status: 'stopped' };
    const snapshot = await quote(offer.url, c);
    if (
      !snapshot ||
      !isDeepStrictEqual(snapshot.offer, offer) ||
      !(await current()) ||
      !(await approval.claim()) ||
      !(await current())
    )
      return { status: 'stopped' };
    const endpoint = new URL(offer.url),
      started = Date.now();
    const { proxy, values } = await mint(endpoint, card, approval.actionId, c);
    return await session(c, endpoint.hostname, proxy, async (page) => {
      const { fields, cards } = snapshot;
      const payload = new URLSearchParams(fields);
      billing.forEach((key, i) => payload.append(cards[key], values[i]));
      const text = payload.toString();
      let issued = false;
      await page.route('**/*', async (route) => {
        const request = route.request();
        if (request.url() !== endpoint.href) return route.abort();
        if (!issued && request.method() === 'GET' && request.isNavigationRequest()) {
          issued = true;
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            headers: {
              'Content-Security-Policy':
                "default-src 'none'; connect-src 'self'; form-action 'none'; base-uri 'none'",
            },
            body: paymentPage(fields, cards),
          });
        }
        if (
          !issued ||
          sent ||
          request.method() !== 'POST' ||
          request.resourceType() !== 'fetch' ||
          request.postData() !== text ||
          request.headers()['idempotency-key'] !== approval.actionId ||
          Date.now() - started > 45000 ||
          !(await current().catch(() => false))
        )
          return route.abort();
        // The authorization check above can yield to a second, identical
        // intercepted request. Claim synchronously after the last await.
        if (sent || Date.now() - started > 45000 || Date.now() >= Date.parse(offer.expiresAt))
          return route.abort();
        sent = true;
        if (c.relay === 'server') {
          // Browser disconnection must not discard a verifiable processor receipt.
          // The payment response stays server-side. This synthetic browser page
          // only needs to know that its one permitted request was intercepted.
          serverReceipt = forwardOrder(proxy, endpoint, text, approval.actionId)
            .then((data) => verifyReceipt(data, offer))
            .catch((): PaymentResult => ({ status: 'uncertain' }));
          return route.fulfill({ status: 204 });
        }
        return route.fallback();
      });
      await page.goto(endpoint.href, { waitUntil: 'domcontentloaded' });
      const fresh = await quote(offer.url, c);
      if (!issued || !fresh || !isDeepStrictEqual(fresh, snapshot) || !(await current()))
        return { status: 'stopped' };
      const result = await page.evaluate(
        async ({ text, id }) => {
          const form = document.forms[0];
          const fields = new URLSearchParams(text);
          for (const [key, value] of fields) (form.elements.namedItem(key) as HTMLInputElement).value = value;
          const body = new URLSearchParams();
          new FormData(form).forEach((value, key) => body.append(key, String(value)));
          if (body.toString() !== text) return;
          const response = await fetch(location.href, {
            method: 'POST',
            credentials: 'omit',
            cache: 'no-store',
            redirect: 'error',
            body,
            headers: { 'Idempotency-Key': id },
            signal: AbortSignal.timeout(9000),
          });
          if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? ''))
            return;
          const r = await response.json();
          return {
            status: r.status,
            order_id: r.order_id,
            currency: r.currency,
            mode: r.mode,
            amount_cents: r.amount_cents,
            reference: r.reference,
          };
        },
        { text, id: approval.actionId },
      );
      if (!sent) return { status: 'stopped' };
      return serverReceipt ?? verifyReceipt(result, offer);
    });
  } catch {
    // Never surface provider errors, tokenized bodies, CDP URLs, or credentials.
    return serverReceipt ?? { status: sent ? 'uncertain' : 'failed' };
  }
}
