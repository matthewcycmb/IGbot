import { createHash } from 'node:crypto';
import type { Page, Request } from 'playwright';
import { snappyForms, snappyPartyLimit } from './big-way';
import { enabledBranch } from './waitlist';
import { tableBrowser } from './table-browser';
import { createComputerChrome } from './computer-chrome';
import { validFormValue, type FormValues } from './request-form';
import { matchesNumber, snappyJoin as join, submitLineup } from './snappy-receipt';
import { restrictSnappyLivePage } from './snappy-live-page';
export { confirmedSnappyReceipt } from './snappy-receipt';

type Preview = { fingerprint: string; waiting?: number };
type Outcome = 'failed' | 'verification' | Awaited<ReturnType<typeof submitLineup>>;
type Approval = {
  fingerprint: string;
  party: string;
  name: string;
  phone: string;
  beforeFill?: () => Promise<boolean>;
};
const host = 'https://gosnappy.io';
const terms = host + '/terms-of-service.html';
const privacy = host + '/privacy-policy.html';
const anchorURL = 'https://www.google.com/recaptcha/api2/anchor?';
// UBC publishes this particular banner outside the form. Never follow it.
const ubcBanner =
  ' Skip the Wait. Enjoy a Free Drink. Tap to Learn https://drive.google.com/file/d/1iZYe48-RJSbBEMGEVHzM0JEeRORyJsrU/view';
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
  [store, street, number]: ReturnType<typeof branch>,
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
      controlCount: controls.length,
      formText: form.innerText.replace(/\s+/g, ' ').trim(),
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
  const profile = snappyForms[number];
  const name = profile?.merchant ?? 'Big Way Hot Pot (' + store + ')';
  const short = profile?.max === 8;
  const sizes = short ? '1 2 3 4 5 6 7 8' : '1 2 3 4 5 6 7 8 9 10';
  const consent =
    "By clicking Join the Waitlist, you agree to Snappy's Terms of Service and Privacy Policy, and to receive text messages from " +
    name +
    ', including waitlist updates, offers, and promotions. Msg & data rates may apply. Msg frequency varies. You may opt out at any time.';
  const copy =
    'Join the waitlist A text notification will be sent when your table is ready. PARTY SIZE* ' +
    sizes +
    (short ? '' : ' More than 10? Enter party size') +
    ' NAME* MOBILE NUMBER* +1 Join the waitlist ' +
    consent +
    (number === 2980 ? ubcBanner : '');
  const count = state.text.match(/ Parties Waiting (\d{1,4}) /);
  check(
    state.valid &&
      state.controlCount === (short ? 13 : 16) &&
      (profile ? state.address === profile.address : state.address?.startsWith(street + ' ')) &&
      state.footer?.endsWith(name) &&
      state.formText.endsWith(consent) &&
      state.buttons.join(' ') === sizes &&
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
      // The anchor can be visible while its verification worker is still
      // loading. Without that worker the site's submit button hangs.
      (u.origin === 'https://www.google.com' &&
        /^\/recaptcha\/(?:api\.js|api2\/(?:anchor|webworker\.js))$/.test(u.pathname)) ||
      (u.origin === 'https://www.gstatic.com' &&
        /^\/recaptcha\/releases\/[\w-]+\/(?:recaptcha__en\.js|styles__ltr\.css)$/.test(u.pathname))
    );
  return (
    request.method() === 'POST' &&
    u.origin === 'https://www.google.com' &&
    /^\/recaptcha\/api2\/(?:reload|clr)$/.test(u.pathname)
  );
}

function sameRequest(request: Request, id: string, approval: Approval, force: boolean) {
  const body = request.postDataJSON();
  return (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    request.headers().storeid === id &&
    matchesNumber(body.storeId, id) &&
    body.customerName === approval.name &&
    // Snappy displays a fixed +1, but some versions serialize only the
    // national digits. Never strip arbitrary prefixes from a proposed POST.
    (body.telephone === approval.phone || body.telephone === '+1' + approval.phone) &&
    matchesNumber(body.numberOfGuests, approval.party) &&
    (body.service === undefined || body.service === 'DINE_IN') &&
    (body.forceLineup === undefined || body.forceLineup === force) &&
    !body.email &&
    !body.noSms &&
    !body.cpAdditionalRequest &&
    typeof body.captchaToken === 'string' &&
    body.captchaToken.length > 0
  );
}

async function fillApproved(page: Page, approval: Approval) {
  const form = page.locator('app-main form');
  await form
    .locator('button[type=button][aria-pressed]')
    .nth(Number(approval.party) - 1)
    .click();
  await form.locator('input#name').fill(approval.name);
  await form.locator('input#mobile').fill(approval.phone);
}

async function waitForAnchor(page: Page) {
  // Initial about:blank can already have a body before the frame commits.
  const iframe = await page.locator(`iframe[title="reCAPTCHA"][src^="${anchorURL}"]`).elementHandle();
  const frame = await iframe.contentFrame();
  check(frame);
  await frame.waitForURL((value) => value.href.startsWith(anchorURL), { waitUntil: 'commit' });
  await frame.locator('body').waitFor({ state: 'attached' });
  return frame;
}

// This is an opt-in, customer-controlled session. Do not use submitLineup
// or drive any verification controls or final action from this path.
export async function prepareSnappyLive(
  page: Page,
  data: { url: string; street: string; fingerprint: string; name: string; phone: string; party: string },
  current: () => Promise<boolean>,
  onConfirmed: () => Promise<void>,
): Promise<() => Promise<void>> {
  try {
    const { url, street, fingerprint, name, party } = data;
    const location = branch(url, street);
    const id = String(location[2]);
    const phone = data.phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    check(
      page.url() === 'about:blank' &&
        page.context().pages().length === 1 &&
        /^[0-9a-f]{64}$/.test(fingerprint) &&
        typeof party === 'string' &&
        /^(?:[1-9]|10)$/.test(party) &&
        Number(party) <= snappyPartyLimit(url) &&
        validFormValue('name', name) &&
        validFormValue('phone', data.phone) &&
        /^[2-9]\d{2}[2-9]\d{6}$/.test(phone),
    );
    const approval = { fingerprint, party, phone, name };
    const force = new URL(url).searchParams.get('force') === 'true';
    page.setDefaultTimeout(6500);
    const enableTap = await restrictSnappyLivePage(page, {
      url,
      id,
      party,
      read: (r) => publicGet(r, id),
      verification,
      matches: (r) => sameRequest(r, id, approval, force),
      current: async () => branch(url, street)[2] === location[2] && (await current()),
      onConfirmed,
    });
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    check(response?.ok() && !response.request().redirectedFrom());
    await waitForAnchor(page);
    check((await review(page, url, location)).fingerprint === fingerprint && (await current()));
    await fillApproved(page, approval);
    check((await review(page, url, location, approval)).fingerprint === fingerprint);
    return await enableTap();
  } catch {
    await page.close().catch(() => {});
    throw Error('Waitlist handoff unavailable.');
  }
}

async function session(url: string, street: string, approval?: Approval): Promise<Preview | Outcome> {
  const location = branch(url, street);
  const id = String(location[2]);
  const cloud = process.env.HUGO_CLOUD === '1';
  const engine = cloud ? tableBrowser(process.env, undefined, 'snappy') : undefined;
  check(!cloud || engine?.remote);
  const chrome = await (engine ? engine.open('gosnappy.io') : createComputerChrome(false));
  let armed = false,
    finalizing = false,
    finished = false,
    blocked = false,
    opened = false,
    verified = '';
  let receipt: ReturnType<typeof submitLineup> | undefined;
  let phase = 'opening';
  let verificationRequired = false;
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
    page.on('dialog', (dialog) => {
      // An open prompt can stall Chromium shutdown even after the server
      // has received a receipt. Never accept it or release another request.
      void dialog.dismiss().catch(() => {});
      stop();
    });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      let attempt = false;
      try {
        const target = request.url();
        const post = request.method() === 'POST' && target === join;
        const captcha = verification(request);
        check(!blocked && !finalizing && !request.redirectedFrom() && (armed || request.method() === 'GET'));
        if (!opened && request.isNavigationRequest() && request.method() === 'GET' && target === url)
          opened = true;
        else if (post) {
          check(
            approval &&
              armed &&
              request.frame() === page.mainFrame() &&
              !request.isNavigationRequest() &&
              sameRequest(request, id, approval, new URL(url).searchParams.get('force') === 'true'),
          );
          attempt = finalizing = true;
          phase = 'approval';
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
        } else if (!captcha && (!publicGet(request, id) || request.isNavigationRequest() || armed)) {
          if (target.startsWith('https://www.google.com/recaptcha/api2/bframe?')) verificationRequired = true;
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
        if (post) {
          const payload = request.postDataBuffer();
          check(approval && payload && !blocked && !receipt);
          receipt = submitLineup(id, approval.party, headers, new Uint8Array(payload));
          // The server owns the only write. The page must never dispatch
          // a second copy or navigate to a URL containing contact details.
          return await route.abort();
        }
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
        if (captcha && target.startsWith(anchorURL)) verified = target;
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
        // A rejected first payload is terminal. Late duplicates must never
        // end the wait for the first request's receipt or cause a retry.
        if (request.url() === join && !finalizing) {
          phase = 'request_mismatch';
          stop();
        }
        await route.abort().catch(() => {});
      }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9000 });
    phase = 'verification_frame';
    const frame = await waitForAnchor(page);
    phase = 'form_review';
    const preview = await review(page, url, location);
    check(!blocked && verified && frame.url() === verified);
    if (!approval) return preview;
    phase = 'approval';
    check(
      preview.fingerprint === approval.fingerprint && (!approval.beforeFill || (await approval.beforeFill())),
    );
    phase = 'fill';
    const form = page.locator('app-main form');
    await fillApproved(page, approval);
    check((await review(page, url, location, approval)).fingerprint === approval.fingerprint && !blocked);
    armed = true;
    phase = 'verification';
    await form.locator('button[type=submit]').click();
    for (let i = 0; i < 100 && !receipt && !finished && !blocked; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
  } catch {
    if (!approval) throw Error('Snappy handoff required');
  } finally {
    blocked = true;
    await chrome.close().catch(() => {});
  }
  // Once sent, even a dialog, closed tab or click exception cannot cut
  // short the bounded server-side receipt check.
  if (receipt) return receipt;
  // Log a fixed stage only. Never log the phone, name, URL or browser errors.
  console.warn('Snappy waitlist incomplete', { phase, sent: false });
  if (verificationRequired || phase === 'verification_frame' || phase === 'verification')
    return 'verification';
  return 'failed';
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
        Number(party) <= snappyPartyLimit(url) &&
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
