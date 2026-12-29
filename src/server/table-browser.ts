import { createComputerChrome } from './computer-chrome';
import { desktopStatus } from './desktop-driver';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, ChromiumBrowser } from 'playwright';
import { z } from 'zod';

type Session = { browser: Browser; pid?: number; sessionId?: string; close(): Promise<void> };
type Driver = {
  remote: boolean;
  native?: true;
  binding: string;
  open(host: string, approved?: boolean): Promise<Session>;
};
type Chromium = Pick<typeof import('playwright').chromium, 'launch' | 'connectOverCDP'>;
const api = 'https://api.browserbase.com/v1/sessions';
const region = 'us-west-2';
// Session admission failed before a browser existed. Never expose provider
// response bodies or interpret this as a sold-out calendar.
export class BrowserCapacityError extends Error {
  constructor() {
    super('Remote browser busy.');
  }
}
const sessionId = z.uuid();
const created = z.object({
  id: sessionId,
  projectId: z.uuid(),
  region: z.literal(region),
  status: z.enum(['PENDING', 'RUNNING']),
  keepAlive: z.literal(false),
  connectUrl: z.string().min(1).max(4096),
});

function socket(raw: string, id: string) {
  const url = new URL(raw);
  if (
    url.protocol !== 'wss:' ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    ![
      'connect.browserbase.com',
      'connect.us-west-2.browserbase.com',
      'connect.usw2.browserbase.com',
    ].includes(url.hostname) ||
    !['/', '/v1/sessions/' + id].includes(url.pathname) ||
    (url.pathname === '/' && !url.searchParams.get('sessionId') && !url.searchParams.get('signingKey')) ||
    url.searchParams.getAll('sessionId').some((value) => value !== id)
  )
    throw Error();
  return url.href;
}

async function openCloud(
  chromium: Chromium,
  host: string,
  key: string,
  projectId: string,
  snappy = false,
): Promise<Session> {
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host)) throw Error('Invalid venue host.');
  if (snappy && host !== 'gosnappy.io') throw Error('Invalid waitlist host.');
  const call = (suffix: string, data: unknown) =>
    fetch(api + suffix, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(suffix ? 2500 : 7000),
      headers: { 'X-BB-API-Key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data),
    });
  let id: string | undefined;
  let browser: ChromiumBrowser | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    // Do not log websocket URLs or provider error bodies. A short TTL
    // expires even a session whose create response never reached us.
    const release = id
      ? call('/' + id, { status: 'REQUEST_RELEASE' }).then((res) => res.body?.cancel())
      : undefined;
    await Promise.allSettled([release, browser?.close()]);
  };
  try {
    const result = await call('', {
      projectId,
      region,
      timeout: 60,
      keepAlive: false,
      proxies: false,
      browserSettings: {
        allowedDomains: snappy ? [host, 'www.google.com', 'www.gstatic.com'] : [host],
        recordSession: false,
        logSession: false,
        solveCaptchas: false,
        verified: false,
        ignoreCertificateErrors: false,
      },
    });
    if (result.status === 429) {
      await result.body?.cancel().catch(() => {});
      throw new BrowserCapacityError();
    }
    if (!result.ok || !result.body || !/^application\/json\b/i.test(result.headers.get('content-type') ?? ''))
      throw Error();
    const reader = result.body.getReader();
    let budget = 16 * 1024;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      budget -= value.byteLength;
      if (budget < 0) {
        await reader.cancel();
        throw Error();
      }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body?.projectId !== projectId) throw Error();
    id = sessionId.parse(body.id);
    const session = created.parse(body);
    browser = await chromium.connectOverCDP(socket(session.connectUrl, id), { timeout: 8000 });
    return { browser, close, sessionId: id };
  } catch (error) {
    await close();
    if (error instanceof BrowserCapacityError) throw error;
    throw Error('Remote browser unavailable.');
  }
}

// Share extraction of the packaged binary on a warm worker. Each inspection
// and submission gets its own disposable process, home and browser profile.
let binary: Promise<string> | undefined;
async function openServerless(host: string, injected?: Chromium): Promise<Session> {
  if (host !== 'gosnappy.io') throw Error('Invalid waitlist host.');
  const home = await mkdtemp(join(tmpdir(), 'hugo-snappy-'));
  const cleanup = () => rm(home, { recursive: true, force: true });
  try {
    const [executablePath, chromium] = await Promise.all([
      (binary ??= import('@sparticuz/chromium').then(({ default: pack }) => pack.executablePath())),
      injected ?? import('playwright-core').then((pw) => pw.chromium),
    ]);
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      timeout: 9000,
      // Use the serverless runtime isolation and Playwright's default flags.
      // The package's optional flags disable web security and site isolation.
      args: [
        '--no-zygote',
        '--disable-gpu',
        '--disable-webgl',
        '--disable-background-networking',
        '--no-pings',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
      env: {
        HOME: home,
        TMPDIR: home,
        FONTCONFIG_PATH: join(tmpdir(), 'fonts'),
        LD_LIBRARY_PATH: join(tmpdir(), 'al2023', 'lib'),
      },
    });
    return { browser, close: () => browser.close().finally(cleanup) };
  } catch {
    await cleanup();
    throw Error('Waitlist browser unavailable.');
  }
}

// The operator chooses the engine in private settings. No guest information,
// URLs from chat, account cookies or booking references create a session.
export function tableBrowser(
  env: NodeJS.ProcessEnv = process.env,
  injected?: Chromium,
  purpose?: 'snappy',
): Driver | undefined {
  if (purpose === 'snappy' && env.HUGO_SNAPPY_BROWSER) {
    if (
      env.HUGO_SNAPPY_BROWSER !== 'serverless' ||
      env.HUGO_CLOUD !== '1' ||
      env.VERCEL !== '1' ||
      env.IGBOT_TABLE_BROWSER ||
      env.DEBUG ||
      env.NODE_DEBUG ||
      env.PWDEBUG ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      (!injected && (process.platform !== 'linux' || process.arch !== 'x64'))
    )
      return;
    return {
      binding: 'serverless/chromium-v1',
      remote: true,
      open: (host) => openServerless(host, injected),
    };
  }
  const driver = env.IGBOT_TABLE_BROWSER || 'local';
  if (env.HUGO_CLOUD === '1' && driver !== 'browserbase') return;
  if (driver === 'local')
    return {
      binding: 'local',
      remote: false,
      async open() {
        const chromium = injected ?? (await import('playwright')).chromium;
        const browser = await chromium.launch({
          channel: 'chrome',
          headless: true,
          chromiumSandbox: true,
          timeout: 9000,
          args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
          env: {},
        });
        return { browser, close: () => browser.close() };
      },
    };
  if (driver === 'agent-desktop') {
    if (
      env.HUGO_ISOLATED_DESKTOP !== '1' ||
      env.DEBUG ||
      env.NODE_DEBUG ||
      env.PWDEBUG ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
    )
      return;
    return {
      binding: 'agent-desktop/1.4.1',
      native: true,
      remote: false,
      async open(_host, approved = false) {
        const status = await desktopStatus();
        if (!status.installed || !status.isolated || !status.accessibility)
          throw Error('Isolated desktop unavailable.');
        // Availability checks use a headless context. Only the privately
        // approved submission needs an OS window.
        return createComputerChrome(approved);
      },
    };
  }
  const key = env.BROWSERBASE_API_KEY;
  const project = env.BROWSERBASE_PROJECT_ID;
  if (
    driver !== 'browserbase' ||
    !key ||
    !/^[!-~]{16,512}$/.test(key) ||
    !project ||
    !sessionId.safeParse(project).success ||
    env.DEBUG ||
    env.PWDEBUG ||
    env.NODE_DEBUG ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    return;
  return {
    binding: 'browserbase/' + region + '/' + project,
    remote: true,
    async open(host) {
      return openCloud(
        injected ?? (await import('playwright')).chromium,
        host,
        key,
        project,
        purpose === 'snappy',
      );
    },
  };
}
