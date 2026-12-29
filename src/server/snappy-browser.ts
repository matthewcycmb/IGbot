import { createHash } from 'node:crypto';
import type { Page, Request } from 'playwright';
import { enabledBranch } from './waitlist';
import { tableBrowser } from './table-browser';
import { createComputerChrome } from './computer-chrome';
import { validFormValue, type FormValues } from './request-form';
import { bookingReference } from './salon-types';

type Preview = { fingerprint: string; waiting?: number };
type Outcome = 'failed' | 'unknown' | 'confirmed';
type Approval = {
  fingerprint: string;
  party: string;
  name: string;
  phone: string;
  beforeFill?: () => Promise<boolean>;
};
const host = 'https://gosnappy.io';
const join = host + '/v1/la/lineup';
const terms = host + '/terms-of-service.html';
const privacy = host + '/privacy-policy.html';
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Snappy handoff required');
}

function branch(url: string, street: string) {
  const match = enabledBranch(url);
  check(
    match &&
      match[1] === street &&
      process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
      !process.env.DEBUG &&
      !process.env.NODE_DEBUG &&
      !process.env.PWDEBUG,
  );
  return match;
}

async function review(
  page: Page,
  url: string,
  street: string,
  store: string,
  filled?: Approval,
): Promise<Preview> {
  check(page.url() === url && page.context().pages().length === 1);
  const form = page.locator('app-main form');
  await form.locator('input#mobile').waitFor({ state: 'visible' });
  const state = await page.evaluate(() => {
    const form = document.querySelector('app-main form') as HTMLFormElement;

    const controls = Array.from(
      form.querySelectorAll<HTMLElement>('input, select, textarea, button, a, [contenteditable]'),
    );
    return {
      valid:
        document.forms.length === 1 &&
        !form.hasAttribute('action') &&
        !document.querySelector('dialog[open], [role=dialog], [role=alert]') &&
        // Google also creates a hidden, sourceless helper frame.
        Array.from(document.querySelectorAll('iframe')).every(
          (frame) =>
            !frame.hasAttribute('srcdoc') &&
            (frame.src.startsWith('https://www.google.com/recaptcha/api2/anchor?') ||
              (!frame.hasAttribute('src') &&
                frame.style.display === 'none' &&
                frame.getClientRects().length === 0)),
        ) &&
        controls.length === 16 &&
        controls.every(
          (n) =>
            n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
            !n.matches(':disabled,[formaction]'),
        ) &&
        Array.from(form.querySelectorAll<HTMLElement>('input#name[name=name][formcontrolname=name]'))
          .length === 1 &&
        Array.from(form.querySelectorAll<HTMLElement>('input#mobile[type=tel][formcontrolname=telephone]'))
          .length === 1 &&
        Array.from(form.querySelectorAll<HTMLElement>('button[type=submit]')).length === 1,
      inputs: Array.from(form.querySelectorAll<HTMLElement>('input')).map(
        (el) => (el as HTMLInputElement).value,
      ),
      buttons: Array.from(form.querySelectorAll<HTMLElement>('button[type=button][aria-pressed]')).map((el) =>
        el.innerText.trim(),
      ),
      selected: Array.from(form.querySelectorAll<HTMLElement>('button[aria-pressed=true]')).map((el) =>
        el.innerText.trim(),
      ),
      links: Array.from(form.querySelectorAll<HTMLElement>('a')).map((el) => (el as HTMLAnchorElement).href),
      text: (document.querySelector('app-main') as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      address: document
        .querySelector<HTMLElement>('footer a[href^="https://www.google.com/maps/search/"]')
        ?.innerText.replace(/\s+/g, ' ')
        .trim(),
      footer: document.querySelector('footer')?.innerText.trim(),
    };
  });
  const name = 'Big Way Hot Pot (' + store + ')';
  const consent =
    "By clicking Join the Waitlist, you agree to Snappy's Terms of Service and Privacy Policy, and to receive text messages from " +
    name +
    ', including waitlist updates, offers, and promotions. Msg & data rates may apply. Msg frequency varies. You may opt out at any time.';
  const copy =
    'Join the waitlist A text notification will be sent when your table is ready. PARTY SIZE* 1 2 3 4 5 6 7 8 9 10 More than 10? Enter party size NAME* MOBILE NUMBER* +1 Join the waitlist ' +
    consent;
  const count = state.text.match(/ Parties Waiting (\d{1,4}) /);
  check(
    state.valid &&
      state.address?.startsWith(street + ' ') &&
      state.footer?.endsWith(name) &&
      state.buttons.join(' ') === '1 2 3 4 5 6 7 8 9 10' &&
      state.selected.length === 1 &&
      state.links.join(' ') === terms + ' ' + privacy &&
      state.text.replace(/ Parties Waiting \d{1,4} /, ' ') === copy,
  );
  check(
    state.inputs[0] === (filled?.name ?? '') &&
      state.inputs[1].replace(/\D/g, '') === (filled?.phone ?? '') &&
      (!filled || state.selected[0] === filled.party),
  );
  return {
    fingerprint: createHash('sha256')
      .update(JSON.stringify([url, state.address, copy, terms, privacy]))
      .digest('hex'),
    ...(count && { waiting: Number(count[1]) }),
  };
}

function publicGet(request: Request, id: string) {
  const u = new URL(request.url());
  if (u.origin !== host || request.method() !== 'GET') return false;
  return (
    !u.search &&
    (/^\/lineup\/(?:(?:runtime|polyfills|main|styles)\.[a-f0-9]{16}\.(?:js|css)|assets\/i18n\/en\.json)$/.test(
      u.pathname,
    ) ||
      ['/v1/rt/store/' + id, '/v1/owa/store_details/' + id].includes(u.pathname) ||
      (u.pathname === '/v1/la/status' && request.headers().storeid === id))
  );
}

// The official page uses invisible reCAPTCHA. Only the site's own integration
// can perform verification. Hand interactive challenges back to the user.
function verification(request: Request) {
  const u = new URL(request.url());
  if (request.method() === 'GET')
    return (
      (u.origin === 'https://www.google.com' && /^\/recaptcha\/(?:api\.js|api2\/anchor)$/.test(u.pathname)) ||
      (u.origin === 'https://www.gstatic.com' &&
        /^\/recaptcha\/releases\/[\w-]+\/(?:recaptcha__en\.js|styles__ltr\.css)$/.test(u.pathname))
    );
  return (
    request.method() === 'POST' &&
    u.origin === 'https://www.google.com' &&
    /^\/recaptcha\/api2\/(?:reload|clr)$/.test(u.pathname)
  );
}

// The site uses numeric and decimal-string IDs. Never coerce an array,
// boolean or object into evidence of the approved branch or party.
const matchesNumber = (value: unknown, expected: string) => value === expected || value === Number(expected);

export function confirmedSnappyReceipt(value: unknown, store: string, party: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return (
    result.status === 'ACTIVE' &&
    (result.success === undefined || result.success === true) &&
    result.error == null &&
    bookingReference(result.myLineupCode) &&
    bookingReference(result.myUuId) &&
    matchesNumber(result.numberOfGuests, party) &&
    (!Object.hasOwn(result, 'storeId') || matchesNumber(result.storeId, store))
  );
}

function sameRequest(request: Request, id: string, approval: Approval) {
  const body = request.postDataJSON();
  return (
    request.headers().storeid === id &&
    matchesNumber(body.storeId, id) &&
    body.customerName === approval.name &&
    body.telephone === '+1' + approval.phone &&
    matchesNumber(body.numberOfGuests, approval.party) &&
    !body.email &&
    !body.noSms &&
    !body.cpAdditionalRequest &&
    typeof body.captchaToken === 'string' &&
    body.captchaToken.length > 0
  );
}

async function session(url: string, street: string, approval?: Approval): Promise<Preview | Outcome> {
  const [store, , number] = branch(url, street);
  const id = String(number);
  const cloud = process.env.HUGO_CLOUD === '1';
  const engine = cloud ? tableBrowser(process.env, undefined, 'snappy') : undefined;
  check(!cloud || engine?.remote);
  const chrome = await (engine ? engine.open('gosnappy.io') : createComputerChrome(false));
  let armed = false,
    sent = false,
    finalizing = false,
    finished = false,
    confirmed = false,
    blocked = false,
    opened = false,
    verified = false;
  try {
    const context = await chrome.browser.newContext({
      permissions: [],
      acceptDownloads: false,
      serviceWorkers: 'block',
      locale: 'en-CA',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const stop = () => {
      blocked = true;
      void context.close().catch(() => {});
    };
    context.on('page', stop);
    page.on('download', stop);
    page.on('dialog', stop);
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      let attempt = false;
      try {
        const target = request.url();
        const post = request.method() === 'POST' && target === join;
        const captcha = verification(request);
        check(
          !blocked &&
            !sent &&
            !finalizing &&
            !request.redirectedFrom() &&
            (armed || request.method() === 'GET'),
        );
        if (!opened && request.isNavigationRequest() && request.method() === 'GET' && target === url)
          opened = true;
        else if (post) {
          check(
            approval &&
              armed &&
              request.frame() === page.mainFrame() &&
              !request.isNavigationRequest() &&
              sameRequest(request, id, approval),
          );
          attempt = finalizing = true;
          // Reserve the single attempt before awaiting the final cancellation check.
          // If the browser closed while waiting, discard the request.
          if (
            (approval.beforeFill && !(await approval.beforeFill())) ||
            blocked ||
            page.isClosed() ||
            page.url() !== url
          ) {
            stop();
            return;
          }
          sent = true;
        } else if (!captcha && (!publicGet(request, id) || request.isNavigationRequest() || armed)) {
          if (request.isNavigationRequest() || request.method() !== 'GET') stop();
          return await route.abort();
        }
        // Chrome's resolver is disabled. Proxy only matched traffic, without
        // persistent credentials, redirects, automatic retries or Set-Cookie.
        const headers = request.headers();
        for (const key of [
          'cookie',
          'authorization',
          'proxy-authorization',
          'content-length',
          'host',
          'accept-encoding',
        ])
          delete headers[key];
        const response = await fetch(target, {
          method: request.method(),
          headers,
          body: request.postDataBuffer() ? new Uint8Array(request.postDataBuffer()!) : undefined,
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(5500),
        });
        check(response.ok && !response.headers.has('content-disposition'));
        check(response.body);
        const chunks: Uint8Array[] = [];
        let remaining = 4 * 1024 * 1024;
        for await (const chunk of response.body) {
          remaining -= chunk.length;
          check(remaining >= 0);
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        if (post) {
          confirmed =
            !!approval &&
            /^application\/json\b/i.test(response.headers.get('content-type') ?? '') &&
            confirmedSnappyReceipt(JSON.parse(bytes.toString()), id, approval.party);
          finished = true;
          return await route.abort();
        }
        if (captcha && target.startsWith('https://www.google.com/recaptcha/api2/anchor?')) verified = true;
        const safe = Object.fromEntries(response.headers);
        for (const key of [
          'set-cookie',
          'content-length',
          'content-encoding',
          'transfer-encoding',
          'connection',
        ])
          delete safe[key];
        await route.fulfill({ status: response.status, headers: safe, body: bytes });
      } catch {
        if (attempt) finished = true;
        await route.abort().catch(() => {});
      }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9000 });
    await page
      .locator('iframe[src^="https://www.google.com/recaptcha/api2/anchor?"]')
      .waitFor({ state: 'attached' });
    await page.waitForFunction(
      () => document.querySelector('iframe[src*="/api2/anchor"]')?.getAttribute('title') === 'reCAPTCHA',
    );
    await page
      .frameLocator('iframe[src^="https://www.google.com/recaptcha/api2/anchor?"]')
      .locator('body')
      .waitFor({ state: 'attached' });
    const preview = await review(page, url, street, store);
    check(!blocked && verified);
    if (!approval) return preview;
    check(
      preview.fingerprint === approval.fingerprint && (!approval.beforeFill || (await approval.beforeFill())),
    );
    const form = page.locator('app-main form');
    await form
      .locator('button[type=button][aria-pressed]')
      .nth(Number(approval.party) - 1)
      .click();
    await form.locator('input#name').fill(approval.name);
    await form.locator('input#mobile').fill(approval.phone);
    check(
      (await review(page, url, street, store, approval)).fingerprint === approval.fingerprint && !blocked,
    );
    armed = true;
    await form.locator('button[type=submit]').click();
    for (let i = 0; i < 100 && !finished && !blocked; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
  } catch {
    if (!approval) throw Error('Snappy handoff required');
  } finally {
    blocked = true;
    await chrome.close().catch(() => {});
  }
  return confirmed ? 'confirmed' : sent ? 'unknown' : 'failed';
}

export async function inspectSnappy(url: string, street: string): Promise<Preview> {
  const preview = await session(url, street);
  check(typeof preview !== 'string');
  return preview;
}
export async function submitSnappy(
  url: string,
  street: string,
  fingerprint: string,
  values: FormValues,
  consent: { kind: 'mobile-after-notice'; promptId: string },
  beforeFill?: () => Promise<boolean>,
): Promise<Outcome> {
  try {
    const { partySize: party, name, phone } = values;
    check(
      // Delivery verifies this exact notice and its reply. Keep the DM ID
      // here only for validation, never in the browser or Snappy payload.
      consent?.kind === 'mobile-after-notice' &&
        typeof consent.promptId === 'string' &&
        consent.promptId.trim().length > 0 &&
        consent.promptId === consent.promptId.trim() &&
        /^[0-9a-f]{64}$/.test(fingerprint) &&
        Object.keys(values).length === 3 &&
        party &&
        /^(?:[1-9]|10)$/.test(party) &&
        name &&
        validFormValue('name', name) &&
        phone &&
        validFormValue('phone', phone),
    );
    const digits = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    check(/^[2-9]\d{2}[2-9]\d{6}$/.test(digits));
    const result = await session(url, street, { fingerprint, name, party, phone: digits, beforeFill });
    return typeof result === 'string' ? result : 'failed';
  } catch {
    return 'failed';
  }
}
