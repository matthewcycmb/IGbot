import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { bookingPageURL } from './booking-page';
import { tableBrowser } from './table-browser';

// The remote browser is offline. Only these bounded, anonymous server
// reads can supply its initial document and same-origin render dependencies.
// Pin the public address for the entire render, including JS asset fetches.
const privateNetworks = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, prefix] = cidr.split('/');
  privateNetworks.addSubnet(address, Number(prefix));
}
const types = {
  document: 'text/html',
  script: 'application/javascript',
  stylesheet: 'text/css',
  data: 'application/json',
};
type Kind = keyof typeof types;
function kind(target: URL, type: string): Kind | undefined {
  if (target.search || target.hash || target.username || target.password) return;
  if (
    (type === 'xhr' || type === 'fetch') &&
    bookingPageURL(target.href)?.href === target.href &&
    /^\/(?:[a-z0-9_-]+\/)*(?:availability|services|hours|schedule|openings|slots)\/?$/i.test(target.pathname)
  )
    return 'data';
  if (
    !/^\/(?:[a-z0-9_-]+\/){0,10}[a-z0-9_.-]{1,120}\.(?:m?js|css)$/i.test(target.pathname) ||
    /(?:^|[\/_.-])(?:token|secret|private|auth|login|logout|session|account|password|submit|payment|callback|redirect|confirm|cancel|delete|key|email|phone)(?:[\/_.-]|$)/i.test(
      target.pathname,
    )
  )
    return;
  if (type === 'script' && /\.m?js$/i.test(target.pathname)) return 'script';
  if (type === 'stylesheet' && /\.css$/i.test(target.pathname)) return 'stylesheet';
}

function retrieve(url: URL, ip: string, type: Kind, signal: AbortSignal, charge: (size: number) => boolean) {
  return new Promise<Buffer>((resolve, reject) => {
    https
      .request(
        url,
        {
          method: 'GET',
          agent: false,
          family: 4,
          lookup: (_host, _options, done) => done(null, ip, 4),
          headers: { Accept: types[type], 'User-Agent': 'Hugo/1.0' },
          signal,
        },
        (res) => {
          const mime = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
          if (
            res.statusCode !== 200 ||
            res.headers['content-disposition'] ||
            (mime !== types[type] && !(type === 'script' && mime === 'text/javascript'))
          ) {
            res.destroy();
            reject(Error());
            return;
          }
          const chunks: Buffer[] = [];
          res
            .on('data', (chunk: Buffer) => {
              if (!charge(chunk.length)) res.destroy(Error());
              else chunks.push(chunk);
            })
            .on('error', reject)
            .on('end', () => resolve(Buffer.concat(chunks)));
        },
      )
      .on('error', reject)
      .end();
  });
}

// Runs in the disposable page. Return a small inert description. Never
// serialize page HTML, field values, selected options, hidden controls,
// script source, form actions, tokens or event handlers.
function snapshot() {
  const { visible } = {
    visible(el: Element) {
      return (
        !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility === 'visible' &&
        getComputedStyle(el).opacity !== '0'
      );
    },
  };
  const links = Array.from(document.links)
    .slice(0, 100)
    .filter(visible)
    .map((a) => ({
      href: a.href.slice(0, 350),
      label: (a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 120),
    }));
  const forms = Array.from(document.forms)
    .slice(0, 8)
    .filter(visible)
    .map((form) => ({
      label: (form.getAttribute('aria-label') || '').slice(0, 90),
      controls: Array.from(form.querySelectorAll('input,textarea,select,button'))
        .slice(0, 50)
        .filter((el) => visible(el) && !el.matches('[disabled],[readonly],[type=hidden]'))
        .map((el) => ({
          tag: el.localName,
          type: el.getAttribute('type') || '',
          name: (el.getAttribute('name') || '').slice(0, 64),
          label: (
            el.getAttribute('aria-label') ||
            el.getAttribute('placeholder') ||
            (el instanceof HTMLButtonElement
              ? el.innerText
              : (el as HTMLInputElement).labels?.[0]?.innerText) ||
            ''
          ).slice(0, 140),
          required: el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
        })),
    }));
  return { text: document.body.innerText.slice(0, 12000), links, forms };
}
function serialize(view: ReturnType<typeof snapshot>) {
  const esc = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const text = (s: string) => esc(s.replace(/https?:\/\/\S+/gi, ''));
  const parts = ['<main>', text(view.text)];
  for (const { label, href } of view.links) {
    if (label && bookingPageURL(href)?.href === href)
      parts.push('<a href="' + esc(href) + '">' + text(label) + '</a>');
  }
  for (const form of view.forms) {
    parts.push('<form aria-label="' + text(form.label) + '">');
    for (const { tag, type, name, label, required } of form.controls) {
      if (!['input', 'textarea', 'button', 'select'].includes(tag)) continue;
      parts.push(
        '<' +
          tag +
          ' type="' +
          esc(type) +
          '" name="' +
          esc(name) +
          '" aria-label="' +
          text(label) +
          '"' +
          (required ? ' required' : '') +
          '>',
      );
      if (tag === 'button') parts.push(text(label));
      if (tag !== 'input') parts.push('</' + tag + '>');
    }
    parts.push('</form>');
  }
  parts.push('</main>');
  const html = parts.join(' ');
  if (html.length <= 64000) return html;
}

export async function renderBookingPage(url: URL, signal: AbortSignal): Promise<string | undefined> {
  const target = bookingPageURL(url.href);
  if (
    signal.aborted ||
    process.env.HUGO_WEB_AGENT !== '1' ||
    !target ||
    target.href !== url.href ||
    !process.env.HUGO_WEB_RENDER_HOSTS?.split(',').some((h) => h.trim().toLowerCase() === target.hostname)
  )
    return;
  const driver = tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' });
  if (!driver?.remote) return;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(14000)]);
  try {
    const ips = await new Resolver({ timeout: 1600, tries: 1 }).resolve4(target.hostname);
    if (!ips.length || ips.some((ip) => !isIPv4(ip) || privateNetworks.check(ip)) || timeout.aborted) return;
    const session = await driver.open(target.hostname);
    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= session.close().catch(() => {});
    };
    timeout.addEventListener('abort', close, { once: true });
    try {
      if (!session.sessionId || timeout.aborted) return;
      const page = await session.browser.newPage({
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const context = page.context();
      context.on('page', close);
      page.on('download', close);
      await context.routeWebSocket('**/*', (socket) => socket.close());
      await context.addInitScript(() => {
        Object.defineProperty(Document.prototype, 'cookie', {
          get() {
            return '';
          },
          set() {},
          configurable: false,
        });
        Object.defineProperty(window, 'open', {
          value() {
            return null;
          },
          writable: false,
          configurable: false,
        });
      });
      let first = true,
        left = 4 * 1024 * 1024,
        requests = 24;
      const seen = new Set<string>();
      await context.route('**/*', async (route) => {
        try {
          const req = route.request();
          const to = new URL(req.url());
          const type = req.isNavigationRequest()
            ? first && req.frame() === page.mainFrame() && to.href === target.href
              ? 'document'
              : undefined
            : kind(to, req.resourceType());
          if (
            closing ||
            timeout.aborted ||
            !type ||
            req.method() !== 'GET' ||
            to.origin !== target.origin ||
            seen.has(to.href) ||
            --requests < 0 ||
            left <= 0
          )
            throw Error();
          seen.add(to.href);
          first = false;
          const body = await retrieve(to, ips[0], type, timeout, (n) => (left -= n) >= 0);
          await route.fulfill({
            status: 200,
            body,
            contentType: types[type],
            headers: {
              'Content-Security-Policy':
                "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin",
              'Referrer-Policy': 'no-referrer',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      const loaded = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 7000 });
      if (!loaded?.ok() || first || closing) return;
      await page.waitForLoadState('networkidle', { timeout: 1600 }).catch(() => {});
      const view = await page.evaluate(snapshot);
      if (!closing && !timeout.aborted && page.url() === target.href) return serialize(view);
    } finally {
      timeout.removeEventListener('abort', close);
      close();
      await closing;
    }
  } catch {
    return;
  }
}
