import type { Browser } from 'playwright';

// No default browser context, remote-debugging attachment, inherited user
// profile or access to a logged-in session. All contexts are disposable.
export async function createComputerChrome(
  native: boolean,
): Promise<{ browser: Browser; pid?: number; close: () => Promise<void> }> {
  if (
    process.env.DEBUG ||
    process.env.NODE_DEBUG ||
    process.env.PWDEBUG ||
    (native && process.env.HUGO_ISOLATED_DESKTOP !== '1')
  )
    throw Error('Isolated Chrome unavailable');
  const { chromium } = await import('playwright');
  const env: Record<string, string> = {};
  if (native && process.platform === 'linux') {
    env.ACCESSIBILITY_ENABLED = '1';
    for (const name of [
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'XAUTHORITY',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
    ]) {
      const v = process.env[name];
      if (v) env[name] = v;
    }
  }
  const launch = {
    env,
    channel: 'chrome',
    chromiumSandbox: true,
    headless: !native,
    timeout: 8000,
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-extensions',
      '--disable-default-apps',
      '--disable-notifications',
      '--no-first-run',
      ...(native ? ['--force-renderer-accessibility'] : []),
    ],
  };
  if (!native) {
    const browser = await chromium.launch(launch);
    return { browser, close: () => browser.close() };
  }
  // Local, unguessable Playwright endpoint. The PID comes only from the
  // freshly spawned child. A desktop client never gets to provide a PID.
  const child = await chromium.launchServer({ ...launch, host: '127.0.0.1', port: 0 });
  const close = async () => {
    await child.close().catch(() => child.kill().catch(() => {}));
  };
  try {
    const pid = child.process().pid;
    if (!pid) throw Error();
    const browser = await chromium.connect(child.wsEndpoint(), { timeout: 3000 });
    return { browser, pid, close };
  } catch {
    await close();
    throw Error('Could not start an isolated session');
  }
}

// Only the offline public-link viewer for known sites may share a Chrome
// process. Each lease creates and destroys its own non-persistent context.
// Bookings, one-off domains and native clicks retain a fresh process per job.
type Launch = ReturnType<typeof createComputerChrome>;
type Warm = {
  pending: Launch;
  active: number;
  used: number;
  idle?: NodeJS.Timeout;
  retired: boolean;
};
let warm: Warm | undefined;
async function retire(pool: Warm) {
  if (warm === pool) warm = undefined;
  pool.retired = true;
  clearTimeout(pool.idle);
  if (pool.active === 0) await pool.pending.then((s) => s.close()).catch(() => {});
}
export async function closeWebPool() {
  if (warm) await retire(warm);
}
function acquire() {
  if (process.env.DEBUG || process.env.NODE_DEBUG || process.env.PWDEBUG)
    throw Error('Isolated Chrome unavailable');
  const pool: Warm = (warm ??= { pending: createComputerChrome(false), active: 0, used: 0, retired: false });
  clearTimeout(pool.idle);
  pool.active++;
  if (++pool.used >= 64) void retire(pool);
  return pool;
}

export async function publicPage(native: boolean, known: boolean) {
  const pool = known && !native ? acquire() : undefined;
  let session: Awaited<Launch> | undefined;
  let page: import('playwright').Page | undefined;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      if (!pool) {
        await session?.close();
        return;
      }
      let healthy = !!page && session?.browser.isConnected();
      try {
        await page?.context().close();
      } catch {
        healthy = false;
      }
      pool.active--;
      if (!healthy || pool.retired) await retire(pool);
      else if (!pool.active)
        pool.idle = setTimeout(() => {
          void retire(pool);
        }, 45000).unref();
    })());
  try {
    session = await (pool?.pending ?? createComputerChrome(native));
    // browser.newPage creates a private context. Close it explicitly even
    // when a navigation fails, the user cancels or the deadline fires.
    page = await session.browser.newPage({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      viewport: { width: 1100, height: 1040 },
    });
    return { page, pid: session.pid, close };
  } catch {
    await close();
    throw Error('Could not start the public browser');
  }
}
