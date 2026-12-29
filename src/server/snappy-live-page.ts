import type { JSHandle, Page, Request } from 'playwright';
import { acknowledgment, confirmedSnappyReceipt, snappyJoin } from './snappy-receipt';

type Policy = {
  url: string;
  id: string;
  party: string;
  read: (request: Request) => boolean;
  verification: (request: Request) => boolean;
  matches: (request: Request) => boolean;
  current: () => Promise<boolean>;
  onConfirmed: () => Promise<void>;
};

const fields = new Set([
  'customerName',
  'telephone',
  'numberOfGuests',
  'storeId',
  'forceLineup',
  'noSms',
  'email',
  'cpAdditionalRequest',
  'service',
  'captchaToken',
]);
const google = 'https://www.google.com';
function googleFrame(u: URL) {
  return u.origin === google && /^\/recaptcha\/api2\/(?:anchor|bframe)$/.test(u.pathname);
}

// Only Google's own frames may request interactive challenge resources.
// The customer handles the entire challenge, including any follow-up.
function verificationAsset(r: Request, u: URL, policy: Policy) {
  if (r.isNavigationRequest()) return r.method() === 'GET' && googleFrame(u);
  if (r.method() === 'GET' && policy.verification(r)) return true;
  if (!googleFrame(new URL(r.frame().url()))) return false;
  if (r.method() === 'POST')
    return (
      policy.verification(r) ||
      (u.origin === google && /^\/recaptcha\/api2\/(?:userverify|replaceimage)$/.test(u.pathname))
    );
  return (
    r.method() === 'GET' &&
    ((u.origin === google && u.pathname === '/recaptcha/api2/payload') ||
      (u.origin === 'https://www.gstatic.com' &&
        /^\/recaptcha\/api2\/(?:logo_48\.png|spinner\.gif)$/.test(u.pathname)))
  );
}

async function readReceipt(r: Request, policy: Policy) {
  const response = await r.response();
  if (!response?.ok() || r.redirectedFrom() || r.redirectedTo() || response.url() !== r.url()) return;
  const headers = response.headers();
  if (
    !/^application\/json\b/i.test(headers['content-type']) ||
    headers['content-disposition'] ||
    Number(headers['content-length']) > 65536
  )
    return;
  const bytes = await response.body();
  if (bytes.length > 65536) return;
  const body: unknown = JSON.parse(bytes.toString());
  if (!acknowledgment(body, policy.id, policy.party)) return;
  return {
    uuid: body.myUuId,
    code: body.myLineupCode,
    active:
      (response.status() === 200 || (r.method() === 'POST' && response.status() === 201)) &&
      confirmedSnappyReceipt(body, policy.id, policy.party),
  };
}

// The handle stays in Playwright. There is no page-callable function that
// can grant permission. The actual Snappy button uses a click handler before
// asynchronous verification and disables itself while awaiting the customer.
async function trustedTap(page: Page) {
  return page.evaluateHandle(() => {
    const form = document.querySelector<HTMLFormElement>('app-main form')!;
    const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const text = form.innerText;
    const name = form.querySelector<HTMLInputElement>('#name')!.value;
    const phone = form.querySelector<HTMLInputElement>('#mobile')!.value;
    const party = form.querySelector('button[aria-pressed=true]');
    const links = Array.from(form.querySelectorAll('a'), (link) => link.href).join('\n');
    let tapped = false;
    window.addEventListener(
      'click',
      (event) => {
        if (!(event.target instanceof Node) || !submit.contains(event.target)) return;
        if (
          !tapped &&
          event.isTrusted &&
          form.isConnected &&
          !submit.disabled &&
          submit.form === form &&
          !submit.hasAttribute('formaction') &&
          !form.hasAttribute('action') &&
          form.innerText === text &&
          form.querySelector<HTMLInputElement>('#name')?.value === name &&
          form.querySelector<HTMLInputElement>('#mobile')?.value === phone &&
          form.querySelector('button[aria-pressed=true]') === party &&
          Array.from(form.querySelectorAll('a'), (link) => link.href).join('\n') === links
        ) {
          tapped = true;
        } else {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    return () => tapped;
  });
}

export async function restrictSnappyLivePage(page: Page, policy: Policy) {
  const context = page.context();
  let opened = false,
    stopped = false,
    reserved = false,
    lookedUp = false,
    confirmed = false;
  let tap: JSHandle<() => boolean> | undefined;
  let receipt: ReturnType<typeof readReceipt> | undefined;
  // At most the original POST and one matching status read. The page can
  // finish rendering before Playwright has received the response body.
  const observations: Promise<void>[] = [];
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void page.close().catch(() => {});
  };
  const confirm = async () => {
    if (confirmed) return;
    confirmed = true;
    await policy.onConfirmed();
  };
  context.on('page', (extra) => {
    void extra.close().catch(() => {});
    stop();
  });
  context.on('serviceworker', stop);
  page.on('close', stop);
  page.on('download', stop);
  page.on('dialog', (dialog) => {
    void dialog.dismiss().catch(() => {});
    stop();
  });
  page.on('framenavigated', (frame) => {
    const next = frame.url();
    if (next === 'about:blank' && (frame !== page.mainFrame() || !opened)) return;
    const u = URL.parse(next);
    if (!u || u.username || u.password) return stop();
    if (frame !== page.mainFrame()) {
      if (!googleFrame(u)) stop();
      return;
    }
    if (next === policy.url) return;
    // Angular pushes a local success URL. It must belong to the actual
    // receipt; never follow a document redirect or trust the URL as proof.
    if (
      !receipt ||
      u.origin !== new URL(policy.url).origin ||
      u.pathname !== '/lineup/success' ||
      u.searchParams.getAll('storeId').length !== 1 ||
      u.searchParams.get('storeId') !== policy.id ||
      u.searchParams.getAll('code').length !== 1
    )
      return stop();
    void receipt
      .then((r) => {
        if (!r || u.searchParams.get('code') !== r.uuid) stop();
      })
      .catch(stop);
  });
  await context.routeWebSocket('**/*', (socket) => socket.close());
  // Chromium follows HTTP redirects internally. Playwright's route handler
  // only sees the first URL, so a 307 could otherwise replay a submitted
  // form at another endpoint without our one-shot check. Stop redirects
  // at the response stage, without replaying or modifying the request.
  const network = await context.newCDPSession(page);
  network.on('Fetch.requestPaused', ({ requestId, responseStatusCode: status }) => {
    const result =
      status && status >= 300 && status < 400
        ? network.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        : network.send('Fetch.continueResponse', { requestId });
    void result.catch(stop);
  });
  await network.send('Fetch.enable', {
    patterns: [{ urlPattern: 'https://gosnappy.io/*', requestStage: 'Response' }],
  });
  await context.route('**/*', async (route, request) => {
    const abort = () => route.abort().catch(() => {});
    try {
      const u = new URL(request.url());
      if (stopped || request.redirectedFrom() || u.username || u.password || u.hash) return abort();
      const main = request.frame() === page.mainFrame();
      if (main && request.isNavigationRequest()) {
        if (opened || request.method() !== 'GET' || u.href !== policy.url) return abort();
        opened = true;
        return await route.fallback();
      }
      if (!opened) return abort();
      if (main && request.method() === 'POST' && u.href === snappyJoin) {
        if (!tap || reserved) return abort();
        // Reserve before every await, including the user-gesture check.
        reserved = true;
        if (
          !/^application\/json\b/i.test(request.headers()['content-type']) ||
          !policy.matches(request) ||
          Object.keys(request.postDataJSON()).some((k) => !fields.has(k)) ||
          !(await tap.evaluate((check) => check())) ||
          !(await policy.current()) ||
          stopped ||
          page.isClosed() ||
          page.url() !== policy.url
        )
          return abort();
        // Observe the one browser request. Never reproduce it with a server
        // fetch, expose identifiers to chat, or retry after a timeout.
        receipt = readReceipt(request, policy).catch(() => undefined);
        observations.push(receipt.then((r) => (r?.active ? confirm() : undefined)).catch(stop));
        return await route.fallback();
      }
      if (main && receipt && request.method() === 'GET' && u.href.startsWith(snappyJoin + '?uuid=')) {
        if (lookedUp || request.headers().storeid !== policy.id) return abort();
        lookedUp = true;
        const first = await receipt;
        if (!first || stopped || u.href !== snappyJoin + '?uuid=' + encodeURIComponent(first.uuid))
          return abort();
        observations.push(
          readReceipt(request, policy)
            .then((r) => {
              if (r?.active && r.uuid === first.uuid && r.code === first.code) return confirm();
            })
            .catch(stop),
        );
      } else if (!main || !policy.read(request)) {
        if (!receipt && verificationAsset(request, u, policy)) return await route.fallback();
        return abort();
      }
      // The merchant app can put contact fields in its SPA success URL.
      // Never propagate that URL as a referrer on follow-up requests.
      if (!receipt) return await route.fallback();
      const headers = request.headers();
      delete headers.referer;
      return await route.fallback({ headers });
    } catch {
      return abort();
    }
  });
  return async () => {
    if (stopped || !opened || page.url() !== policy.url) throw Error('Waitlist closed.');
    tap = await trustedTap(page);
    return async () => {
      await Promise.allSettled(observations);
    };
  };
}
