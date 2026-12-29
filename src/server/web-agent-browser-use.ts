import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser } from 'playwright';
import { z } from 'zod';
import { inferControl } from './agent-s';

export type Goal = 'booking' | 'availability' | 'cancellation';
const api = 'https://api.browser-use.com/api/v4';
const id = z.uuid();
const goals: Record<Goal, string> = {
  booking: 'open the public booking page',
  availability: 'view available times or the public calendar',
  cancellation: 'read the cancellation policy',
};

// Never pass through page text, a pasted link or a chat message. Only these
// plain UI words can appear on the disposable menu. Keep the original indices.
const words = new Set(
  (
    'a an and at for in of on or our the to your now online here today how new upcoming next all ' +
    'see view show make get find check choose select start open request explore browse search ' +
    'book booking bookings reserve reservation reservations schedule scheduling appointment appointments ' +
    'visit visits table tables seat seats spot spots class classes service services consultation session ' +
    'slot slots calendar date dates time times availability available openings page options ' +
    'cancel cancellation cancellations policy policies terms details info information rules questions faq ' +
    'home menu about contact hours locations pricing prices help'
  ).split(' '),
);
export function menu(labels: string[], goal: Goal) {
  if (
    typeof goal !== 'string' ||
    !Object.hasOwn(goals, goal) ||
    !Array.isArray(labels) ||
    !labels.length ||
    labels.length > 20
  )
    return;
  const options: string[] = [];
  for (const label of labels) {
    if (typeof label !== 'string' || label.length > 64 || !/^[a-zA-Z ]+$/.test(label)) return;
    const text = label.toLowerCase().trim().replace(/ +/g, ' ');
    if (options.includes(text) || !text.split(' ').every((word) => words.has(word))) return;
    options.push(text);
  }
  return options;
}

export function eligible(label: string, goal: Goal) {
  if (goal === 'cancellation')
    return (
      /\bcancellations?\b/.test(label) && /\b(?:polic(?:y|ies)|terms|rules|info|information)\b/.test(label)
    );
  if (/\b(?:cancel\w*|polic\w*|terms|rules|faq|help)\b/.test(label)) return false;
  return /\b(?:book\w*|reserv\w*|schedul\w*|appointments?|visits?|tables?|slots?|openings|available|availability|times?|calendar|classes|sessions?)\b/.test(
    label,
  );
}

function client(key: string) {
  return async (path: string, signal: AbortSignal, method = 'GET', data?: object): Promise<unknown> => {
    signal.throwIfAborted();
    const response = await fetch(api + path, {
      method,
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'X-Browser-Use-API-Key': key,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: data && JSON.stringify(data),
    });
    if (method === 'DELETE') {
      if (response.status === 204) return;
      await response.body?.cancel();
      throw Error();
    }
    if (
      !response.ok ||
      !response.body ||
      !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
    ) {
      await response.body?.cancel();
      throw Error();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let budget = 65536;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      budget -= value.byteLength;
      if (budget < 0) {
        await reader.cancel();
        throw Error();
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
}
type Client = ReturnType<typeof client>;

// https://docs.browser-use.com/cloud/browser/network-policies
// Validate the existing deny-all policy before each run. Never create, relax
// or remove a project policy, including when a run fails or times out.
async function hosted(call: Client, options: string[], goal: Goal, policy: string, signal: AbortSignal) {
  const networkPolicyId = id.parse(policy);
  z.object({
    id: z.literal(networkPolicyId),
    defaultAction: z.literal('block'),
    allow: z.object({ domains: z.array(z.string()).length(0) }),
  }).parse(await call('/network-policies/' + networkPolicyId, signal));
  signal.throwIfAborted();
  // Let creation finish within its own short timeout even if the caller
  // cancels, so we can recover the session ID and cancel it in finally.
  const start = await call('/runs', AbortSignal.timeout(4000), 'POST', {
    task: [
      'Classify a static menu offline. Do not browse, search, use tools, enter data or perform actions.',
      'Select the one public navigation label to ' + goals[goal] + '.',
      'Return its zero-based index, or -1 if unsure or ambiguous. Menu data:',
      JSON.stringify(options),
    ].join(' '),
    browserSettings: { networkPolicyId, record: false, solveCaptchas: false },
    agentmail: false,
    model: 'bu-4.0-mini',
    modelParams: { reasoning: { effort: 'low' } },
    maxCostUsd: 0.02, // Model/search threshold. Browser minutes are billed separately.
    keepAlive: 120, // Provider minimum if session cleanup fails.
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['index'],
      properties: { index: { type: 'integer', minimum: -1, maximum: options.length - 1 } },
    },
  });
  const { sessionId } = z.object({ sessionId: id }).parse(start);
  try {
    const run = z.object({ id, status: z.string() }).parse(start);
    const path = '/runs/' + run.id;
    let status = run.status;
    for (let i = 0; i < 10 && ['queued', 'dispatching', 'running'].includes(status); i++) {
      await sleep(i ? 1000 : 500, undefined, { signal });
      status = z.object({ status: z.string() }).parse(await call(path + '/status', signal)).status;
    }
    if (status !== 'completed') return;
    const result = z
      .object({
        id: z.literal(run.id),
        sessionId: z.literal(sessionId),
        status: z.literal('completed'),
        error: z.null().optional(),
        output: z.strictObject({
          index: z
            .int()
            .min(-1)
            .max(options.length - 1),
        }),
      })
      .parse(await call(path, signal));
    return result.output.index;
  } finally {
    // V4 archives this one session and cancels any in-flight work. No
    // follow-ups, shared profiles, payments or persistent workspaces reused.
    const archive = () => call('/sessions/' + sessionId, AbortSignal.timeout(1500), 'DELETE');
    // Deletion is idempotent. A lost response can leave a billed run active.
    await archive().catch(archive);
  }
}

// Without a hosted agent policy, render an inert mirror on Browser Use Cloud.
// The existing image selector gets only a numbered screenshot. Never connect
// to a user URL or expose the API key in a CDP URL, prompt or error.
async function mirror(call: Client, options: string[], goal: Goal, signal: AbortSignal) {
  if (!process.env.OPENAI_API_KEY?.trim()) return;
  const { chromium } = await import('playwright');
  signal.throwIfAborted();
  const session = await call('/browsers', AbortSignal.timeout(4000), 'POST', {
    timeout: 1,
    enableRecording: false,
    solveCaptchas: false,
  });
  const { id: sessionId } = z.object({ id }).parse(session);
  const path = '/browsers/' + sessionId;
  let browser: Browser | undefined;
  const close = () => {
    void browser?.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    z.object({ status: z.literal('active') }).parse(session);
    const ticket = z
      .object({
        cdpBaseUrl: z.string().max(2048),
        token: z.string().regex(/^[A-Za-z0-9._-]{8,2048}$/),
      })
      .parse(await call(path + '/access-tokens', signal, 'POST', { ttlSeconds: 60 }));
    const socket = new URL(ticket.cdpBaseUrl);
    if (
      !['https:', 'wss:'].includes(socket.protocol) ||
      !socket.hostname.endsWith('.browser-use.com') ||
      socket.href.includes(ticket.token) ||
      socket.port ||
      socket.username ||
      socket.password ||
      socket.hash ||
      socket.search
    )
      return;
    socket.protocol = 'wss:';
    signal.throwIfAborted();
    browser = await chromium.connectOverCDP(socket.href, {
      headers: { Authorization: 'Bearer ' + ticket.token },
      timeout: 3500,
    });
    signal.throwIfAborted();
    const context = await browser.newContext({
      offline: true,
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: { width: 840, height: 900 },
    });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    const rows = options.map(
      (label, i) => '<p><button type="button">' + (i + 1) + '. ' + label + '</button></p>',
    );
    await page.setContent(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'">` +
        rows.join(''),
      { timeout: 1500 },
    );
    const png = await page.screenshot({ timeout: 1500 });
    if (page.url() !== 'about:blank' || png.length < 8 || png.length > 1024 * 1024) return;
    signal.throwIfAborted();
    const answer = await inferControl(
      'Choose the one numbered public link to ' +
        goals[goal] +
        '. Use agent.choose(N) or agent.abstain() if unsure.',
      png,
      signal,
    );
    const match = /^agent\.choose\(([1-9]\d?)\)$/.exec(answer);
    if (match) return Number(match[1]) - 1;
  } finally {
    signal.removeEventListener('abort', close);
    close();
    // Disconnecting CDP alone does not stop billing.
    z.object({ id: z.literal(sessionId), status: z.literal('stopped') }).parse(
      await call(path, AbortSignal.timeout(1800), 'PATCH', { action: 'stop' }),
    );
  }
}

// A zero-based hint only. The caller validates the destination and independently
// authorizes any navigation. A hint never confirms a transaction.
export async function browserUseChoice(
  labels: string[],
  goal: Goal,
  signal: AbortSignal,
): Promise<number | undefined> {
  const {
    HUGO_BROWSER_USE_ENABLED,
    BROWSER_USE_API_KEY: key,
    HUGO_BROWSER_USE_POLICY_ID: policy,
  } = process.env;
  if (
    HUGO_BROWSER_USE_ENABLED !== '1' ||
    !key ||
    !/^[!-~]{1,512}$/.test(key) ||
    signal.aborted ||
    process.env.DEBUG ||
    process.env.NODE_DEBUG ||
    process.env.PWDEBUG ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    return;
  const options = menu(labels, goal);
  if (!options?.some((label) => eligible(label, goal))) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  try {
    const call = client(key);
    const index = policy
      ? await hosted(call, options, goal, policy, deadline)
      : await mirror(call, options, goal, deadline);
    if (
      !deadline.aborted &&
      index !== undefined &&
      index >= 0 &&
      index < options.length &&
      eligible(options[index], goal)
    )
      return index;
  } catch {
    // Do not retry a charged run, expose provider errors or infer a booking.
  }
}
