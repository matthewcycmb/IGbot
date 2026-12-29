import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'node:util';
import { snappyPartyLimit } from '../src/server/big-way';
import { createComputerChrome } from '../src/server/computer-chrome';
import {
  confirmedSnappyReceipt,
  inspectSnappy,
  prepareSnappyLive,
  submitSnappy,
} from '../src/server/snappy-browser';

const url = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
const street = '2929 Barnet Hwy';
const values = { partySize: '1', name: 'Jamie Test', phone: '604-555-0100' };
const notice = { kind: 'mobile-after-notice', promptId: 'offline-disclosure-id' } as const;
const active = { status: 'ACTIVE', myUuId: 'fixture-123', myLineupCode: 'A1', numberOfGuests: 1 };
const joinUrl = 'https://gosnappy.io/v1/la/lineup';
const lookupUrl = joinUrl + '?uuid=' + active.myUuId;
const burnaby = 'https://gosnappy.io/lineup/?force=true&storeId=2979';

test('party limits follow the exact branch URL and can’t be changed by query parameters', () => {
  assert.equal(snappyPartyLimit(url), 10);
  assert.equal(snappyPartyLimit(burnaby), 8);
  assert.equal(snappyPartyLimit(burnaby + '&storeId=5065'), 0);
  assert.equal(snappyPartyLimit('https://gosnappy.io/lineup/?storeId=2979'), 0);
});

test('Snappy requires unambiguous identifiers and a matching party and branch when echoed', () => {
  const verify = (result: unknown) => confirmedSnappyReceipt(result, '5065', '1');
  assert(verify(active));
  assert(verify({ ...active, numberOfGuests: '1', storeId: 5065, success: true }));
  assert(verify({ ...active, storeId: '5065' }));
  for (const key of ['myUuId', 'myLineupCode']) {
    for (const value of ['', ' ', 'pending', 'null', 'unknown', '0', 'A1\n', 1, ['A1'], null, undefined])
      assert.equal(verify({ ...active, [key]: value }), false);
  }
  for (const patch of [
    { status: 'WAITING' },
    { storeId: 2979 },
    { storeId: [5065] },
    { storeId: null },
    { numberOfGuests: 2 },
    { numberOfGuests: [1] },
    { numberOfGuests: true },
    { success: false },
    { error: 'conflicting result' },
  ])
    assert.equal(verify({ ...active, ...patch }), false);
});
const formFixture = `<!doctype html><html><body>
<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?fixture"></iframe>
<app-main><h2>Join the waitlist</h2><p>A text notification will be sent when your table is ready.</p>
<div>Parties Waiting 20</div>
<form>
PARTY SIZE*
${Array.from({ length: 10 }, (_, i) => '<button type="button" aria-pressed="' + (i === 3) + '">' + (i + 1) + '</button>').join(' ')}
<button type="button">More than 10? Enter party size</button>
NAME* <input id="name" name="name" formcontrolname="name">
MOBILE NUMBER* +1 <input id="mobile" type="tel" formcontrolname="telephone">
<button type="submit">Join the waitlist</button>
<p>By clicking Join the Waitlist, you agree to Snappy's <a href="https://gosnappy.io/terms-of-service.html">Terms of Service</a> and <a href="https://gosnappy.io/privacy-policy.html">Privacy Policy</a>, and to receive text messages from Big Way Hot Pot (Coquitlam), including waitlist updates, offers, and promotions. Msg &amp; data rates may apply. Msg frequency varies. You may opt out at any time.</p>
</form></app-main><footer><a href="https://www.google.com/maps/search/?address">2929 Barnet Hwy Unit 2660<br>Coquitlam</a> © 2026 Big Way Hot Pot (Coquitlam)</footer>
<script>
document.querySelectorAll('[aria-pressed]').forEach(b=>b.onclick=()=>{
document.querySelector('[aria-pressed=true]').setAttribute('aria-pressed','false');
b.setAttribute('aria-pressed','true');
});
`;
const fixture =
  formFixture +
  `
document.querySelector('form').onsubmit=e=>{
e.preventDefault();
const body = JSON.stringify({customerName:document.querySelector('#name').value, telephone:'+1'+document.querySelector('#mobile').value, numberOfGuests:document.querySelector('[aria-pressed=true]').innerText,storeId:5065,captchaToken:'offline fixture only'});
for(let i=0;i<2;i++) fetch('/v1/la/lineup',{method:'POST',headers:{storeid:'5065','content-type':'application/json'},body}).catch(()=>{});
};
</script></body></html>`;

// This iframe and its worker are both served by the offline fetch mock. The
// form cannot issue its request until the worker replies to the iframe.
const workerUrl = 'https://www.google.com/recaptcha/api2/webworker.js?hl=en&v=fixture';
const workerFrame = `<body><script>
window.onmessage = event => {
  if (event.origin !== 'https://gosnappy.io' || event.data !== 'start') return;
  const worker = new Worker('${workerUrl}');
  worker.onmessage = reply => parent.postMessage(reply.data, event.origin);
  worker.postMessage('start');
};
</script></body>`;
const nationalFixture =
  formFixture +
  `
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  document.querySelector('iframe').contentWindow.postMessage('start', 'https://www.google.com');
};
window.onmessage = event => {
  if (event.origin !== 'https://www.google.com' || event.data !== 'fixture') return;
  const body = JSON.stringify({
    forceLineup: true, noSms: false, storeId: '5065',
    customerName: document.querySelector('#name').value, email: '',
    telephone: document.querySelector('#mobile').value, cpAdditionalRequest: '',
    service: 'DINE_IN', numberOfGuests: Number(document.querySelector('[aria-pressed=true]').innerText),
    captchaToken: event.data
  });
  for (let i=0; i<2; i++) fetch('/v1/la/lineup', {
    method: 'POST', headers: {storeid:'5065', 'content-type':'application/json'}, body
  }).catch(()=>{});
};
</script></body></html>`;

test('Snappy rejects mismatched branches, URLs and extraneous fields before launch', async () => {
  await assert.rejects(inspectSnappy(url, 'another street'));
  await assert.rejects(inspectSnappy(url + '&x=1', street));
  assert.equal(
    await submitSnappy(url, street, 'a'.repeat(64), { ...values, email: 'a@invalid.test' }, notice),
    'failed',
  );
});

test(
  'offline Snappy DOM binds the precise form to the approval, respects stop and allows only one dispatch',
  {
    skip:
      !['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((path) => existsSync(path)) ||
      !!process.env.DEBUG,
  },
  async (t) => {
    const env = { ...process.env };
    t.after(() => {
      for (const k of ['HUGO_WEB_ENABLED', 'HUGO_CLOUD', 'HUGO_BIG_WAY_STORES']) {
        if (env[k] === undefined) delete process.env[k];
        else process.env[k] = env[k];
      }
    });
    Object.assign(process.env, { HUGO_WEB_ENABLED: '1', HUGO_CLOUD: '0', HUGO_BIG_WAY_STORES: '5065' });
    let html = fixture;
    let pageUrl = url;
    let anchorDelay = 0;
    let anchorHtml = '<body>offline</body>';
    let receipt: typeof active & { storeId?: number } = active;
    let joinReply: (() => Response | Promise<Response>) | undefined;
    let lookupReply: (() => Response) | undefined;
    const lookups: RequestInit[] = [];
    const warnings: string[] = [];
    t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(format(...args)));
    const posts: unknown[] = [];
    const seen: string[] = [];
    t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
      seen.push(target);
      if (target === pageUrl || target === 'https://www.google.com/recaptcha/api2/anchor?fixture') {
        if (target !== pageUrl && anchorDelay) await delay(anchorDelay);
        return new Response(target === pageUrl ? html : anchorHtml, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (target === workerUrl && init.method === 'GET')
        return new Response("self.onmessage = () => self.postMessage('fixture');", {
          headers: { 'content-type': 'application/javascript' },
        });
      if (target === lookupUrl && (init.method ?? 'GET') === 'GET' && lookupReply) {
        lookups.push(init);
        return lookupReply();
      }
      if (target === joinUrl && init.method === 'POST') {
        assert.doesNotMatch(
          Buffer.from(init.body as Uint8Array).toString(),
          /offline-disclosure-id|mobile-after-notice/,
        );
        posts.push(JSON.parse(Buffer.from(init.body as Uint8Array).toString()));
        return joinReply ? joinReply() : Response.json(receipt);
      }
      throw Error('offline');
    });
    for (const invalid of [
      undefined,
      'join with texts',
      {},
      { kind: 'mobile-after-notice' },
      { ...notice, promptId: '' },
      { ...notice, promptId: ' \t\n' },
      { ...notice, promptId: 42 },
      { ...notice, kind: 'another-prompt' },
    ]) {
      assert.equal(
        await submitSnappy(
          url,
          street,
          'a'.repeat(64),
          values,
          invalid as Parameters<typeof submitSnappy>[4],
        ),
        'failed',
      );
    }
    assert.deepEqual(seen, []);
    const preview = await inspectSnappy(url, street);
    assert.equal(preview.waiting, 20);
    assert.match(preview.fingerprint, /^[a-f0-9]{64}$/);
    html = fixture.replace('offers, and promotions', 'different terms');
    await assert.rejects(inspectSnappy(url, street));
    html = fixture.replace('Waiting 20', 'Waiting 19');
    let checks = 0;
    const submit = (ok: boolean) =>
      submitSnappy(url, street, preview.fingerprint, values, notice, async () => {
        checks++;
        return ok;
      });
    assert.equal(await submit(false), 'failed');
    assert.equal(checks, 1);
    assert.deepEqual(posts, []);
    assert.equal(await submit(true), 'confirmed');
    assert.equal(checks, 3);
    assert.equal(posts.length, 1);
    assert.equal(seen.length, 9);
    let stillApproved = true;
    assert.equal(
      await submitSnappy(url, street, preview.fingerprint, values, notice, async () => {
        const ok = stillApproved;
        stillApproved = false;
        return ok;
      }),
      'failed',
    );
    assert.equal(posts.length, 1);
    receipt = { ...active, storeId: 2979 };
    assert.equal(await submit(true), 'unknown');
    assert.equal(posts.length, 2);

    await t.test('Coquitlam selects five instead of the default four and verifies the receipt', async () => {
      html = fixture.replace('Waiting 20', 'Waiting 0');
      receipt = { ...active, storeId: 5065, numberOfGuests: 5 };
      const details = { partySize: '5', name: 'Casey', phone: '+12365550151' };
      const before = posts.length;
      const current = await inspectSnappy(url, street);
      assert.equal(current.waiting, 0);
      assert.equal(
        await submitSnappy(url, street, current.fingerprint, details, notice, async () => true),
        'confirmed',
      );
      assert.deepEqual(posts.slice(before), [
        {
          customerName: 'Casey',
          telephone: '+12365550151',
          numberOfGuests: '5',
          storeId: 5065,
          captchaToken: 'offline fixture only',
        },
      ]);
    });
    await t.test(
      'Coquitlam accepts exactly the approved national digits after the iframe worker runs',
      async () => {
        html = nationalFixture;
        anchorHtml = workerFrame;
        receipt = { ...active, storeId: 5065, numberOfGuests: 4 };
        const details = { partySize: '4', name: 'Casey', phone: '+12365550151' };
        const before = posts.length;
        const submitParty = () => submitSnappy(url, street, preview.fingerprint, details, notice);
        const firstRead = seen.length;
        assert.equal(await submitParty(), 'confirmed');
        assert.deepEqual(seen.slice(firstRead), [
          url,
          'https://www.google.com/recaptcha/api2/anchor?fixture',
          workerUrl,
          'https://gosnappy.io/v1/la/lineup',
        ]);
        assert.deepEqual(posts.slice(before), [
          {
            forceLineup: true,
            noSms: false,
            storeId: '5065',
            customerName: 'Casey',
            email: '',
            telephone: '2365550151',
            cpAdditionalRequest: '',
            service: 'DINE_IN',
            numberOfGuests: 4,
            captchaToken: 'fixture',
          },
        ]);
        // The rendered field is still correct, only the outgoing number changed.
        html = nationalFixture.replace("document.querySelector('#mobile').value", "'2365550152'");
        const secondRead = seen.length;
        assert.equal(await submitParty(), 'failed');
        assert.deepEqual(seen.slice(secondRead), [
          url,
          'https://www.google.com/recaptcha/api2/anchor?fixture',
          workerUrl,
        ]);
        assert.equal(posts.length, before + 1);
        anchorHtml = '<body>offline</body>';
      },
    );
    await t.test(
      'Snappy classifies rejections without retrying, and checks only incomplete receipts by ID',
      async (suite) => {
        // The form issues two concurrent requests on every click. Simulate a
        // dialog when the browser's duplicate is refused during receipt checks.
        const withDialog = fixture.replace('.catch(()=>{})', ".catch(()=>alert('connection closed'))");
        const partial = { myLineupCode: active.myLineupCode, myUuId: active.myUuId };
        const full = { ...active, storeId: 5065 };
        const raw = 'Private error text Jamie Test 6045550100 ' + lookupUrl;
        const cases: {
          label: string;
          status?: number;
          body: unknown;
          lookup?: () => Response;
          outcome: string;
          delayMs?: number;
        }[] = [
          { label: 'generic rejection', status: 400, body: { errorMsg: raw }, outcome: 'rejected' },
          {
            label: 'invalid number',
            status: 400,
            body: { errorMsg: 'Invalid mobile number' },
            outcome: 'invalid_mobile',
          },
          {
            label: 'verification challenge',
            status: 400,
            body: { errorMsg: 'reCAPTCHA verification failed' },
            outcome: 'challenge',
          },
          { label: 'access denied', status: 403, body: { errorMsg: 'Forbidden' }, outcome: 'denied' },
          {
            label: 'conflicting verification',
            status: 409,
            body: { errorMsg: 'verification' },
            outcome: 'unknown',
          },
          {
            label: 'verification limited',
            status: 400,
            body: { errorMsg: 'Too many verification attempts' },
            outcome: 'limited',
          },
          {
            label: 'already joined',
            status: 400,
            body: { errorMsg: 'You are already on the waitlist' },
            outcome: 'duplicate',
          },
          { label: 'rate limit', status: 429, body: { errorMsg: raw }, outcome: 'limited' },
          { label: 'server failure', status: 503, body: { errorMsg: raw }, outcome: 'unknown' },
          { label: 'conflicting POST party', body: { ...full, numberOfGuests: 2 }, outcome: 'unknown' },
          { label: 'conflicting POST branch', body: { ...full, storeId: 2979 }, outcome: 'unknown' },
          {
            label: 'delayed receipt survives a duplicate request and dialog',
            body: partial,
            delayMs: 250,
            lookup: () => Response.json(full),
            outcome: 'confirmed',
          },
          {
            label: 'wrong party on lookup',
            body: partial,
            lookup: () => Response.json({ ...full, numberOfGuests: 2 }),
            outcome: 'unknown',
          },
          {
            label: 'wrong UUID on lookup',
            body: partial,
            lookup: () => Response.json({ ...full, myUuId: 'other-uuid' }),
            outcome: 'unknown',
          },
          {
            label: 'wrong code on lookup',
            body: partial,
            lookup: () => Response.json({ ...full, myLineupCode: 'B2' }),
            outcome: 'unknown',
          },
          {
            label: 'redirect response on lookup',
            body: partial,
            lookup: () => Response.redirect('https://other.invalid/receipt'),
            outcome: 'unknown',
          },
          {
            label: 'matching receipt from a followed redirect',
            body: partial,
            lookup: () => Object.defineProperty(Response.json(full), 'redirected', { value: true }),
            outcome: 'unknown',
          },
        ];
        for (const item of cases) {
          await suite.test(item.label, async () => {
            const first = seen.length;
            const before = posts.length;
            const reads = lookups.length;
            html = item.delayMs ? withDialog : fixture;
            joinReply = async () => {
              if (item.delayMs) await delay(item.delayMs);
              return Response.json(item.body, { status: item.status ?? 200 });
            };
            lookupReply = item.lookup;
            const outcome = await submit(true);
            assert.equal(posts.length, before + 1);
            assert.deepEqual(seen.slice(first), [
              url,
              'https://www.google.com/recaptcha/api2/anchor?fixture',
              joinUrl,
              ...(item.lookup ? [lookupUrl] : []),
            ]);
            assert.equal(lookups.length, reads + Number(!!item.lookup));
            if (item.lookup) {
              const request = lookups[reads];
              const headers = new Headers(request.headers);
              assert.equal(headers.get('storeid'), '5065');
              assert.equal(headers.get('app-name'), 'LA');
              assert.equal(request.redirect, 'error');
              assert.equal(request.body ?? null, null);
              assert.doesNotMatch(
                JSON.stringify([...headers]),
                /Jamie|6045550100|cookie|authorization|fixture-123|offline fixture/i,
              );
            }
            assert.equal(outcome, item.outcome);
          });
        }
        joinReply = lookupReply = undefined;
        assert.doesNotMatch(
          warnings.join('\n'),
          /Jamie|604[- ]?555[- ]?0100|fixture-123|other-uuid|https?:\/\/|private error text|errorMsg|offline fixture|Invalid mobile number|reCAPTCHA verification failed|already on the waitlist/i,
        );
      },
    );
    await t.test(
      'Burnaby needs its exact eight-person form, approved address and bilingual merchant',
      async () => {
        pageUrl = burnaby;
        const street = '4300 Kingsway';
        const local = fixture
          .replaceAll('5065', '2979')
          .replaceAll('Big Way Hot Pot (Coquitlam)', 'Big Way Hot Pot 大味 (Burnaby)')
          .replace('2929 Barnet Hwy Unit 2660<br>Coquitlam', '7-4300 Kingsway<br>Burnaby');
        const short = local.replace(
          /<button type="button" aria-pressed="false">9<\/button>[^]*?Enter party size<\/button>/,
          '',
        );
        const before = posts.length;
        html = short;
        await assert.rejects(inspectSnappy(pageUrl, street)); // Not enabled by the branch directory.
        process.env.HUGO_BIG_WAY_STORES = '2979';
        anchorDelay = 250;
        const current = await inspectSnappy(pageUrl, street);
        assert.equal(current.waiting, 20);
        anchorDelay = 0;
        const submitParty = (partySize: string) =>
          submitSnappy(pageUrl, street, current.fingerprint, { ...values, partySize }, notice);
        const previousReads = seen.length;
        assert.equal(await submitParty('9'), 'failed');
        assert.equal(seen.length, previousReads);
        receipt = { ...active, storeId: 2979, numberOfGuests: 8 };
        assert.equal(await submitParty('8'), 'confirmed');
        assert.equal(posts.length, before + 1);
        for (html of [
          local,
          short.replace('7-4300 Kingsway', '7-4250 Kingsway'),
          short.replaceAll('大味 (Burnaby)', '大味 (Richmond）'),
          short.replace('offers, and promotions', 'different terms'),
        ])
          await assert.rejects(inspectSnappy(pageUrl, street));
        assert.equal(posts.length, before + 1);
      },
    );
  },
);

// This host is never contacted. Chrome has DNS disabled, the context is
// offline, fixture routes answer all allowed requests and Node fetch is mocked.
test(
  'offline Snappy Live View allows one reviewed customer action',
  {
    skip:
      !['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p)) ||
      !!process.env.DEBUG,
  },
  async (t) => {
    const old = { ...process.env };
    const settings = { HUGO_WEB_ENABLED: '1', HUGO_CLOUD: '0', HUGO_BIG_WAY_STORES: '5065' };
    Object.assign(process.env, settings);
    t.after(() => {
      for (const key of Object.keys(settings)) {
        if (old[key] === undefined) delete process.env[key];
        else process.env[key] = old[key];
      }
    });
    const frame = 'https://www.google.com/recaptcha/api2/anchor?fixture';
    const challenge = 'https://www.google.com/recaptcha/api2/bframe?fixture';
    const nodeReads: string[] = [];
    t.mock.method(globalThis, 'fetch', async (target: string) => {
      nodeReads.push(target);
      if (target !== url && target !== frame) throw Error('offline');
      return new Response(target === url ? fixture : '<body>offline</body>', {
        headers: { 'content-type': 'text/html' },
      });
    });
    const { fingerprint } = await inspectSnappy(url, street);
    const data = { url, street, fingerprint, name: values.name, phone: '+16045550100', party: '5' };
    const entry = { ...active, storeId: 5065, numberOfGuests: 5 };
    const html =
      formFixture +
      `
document.querySelector('form').onsubmit=async event=>{
  event.preventDefault();
  const body = JSON.stringify({
    customerName:document.querySelector('#name').value, telephone:document.querySelector('#mobile').value,
    numberOfGuests:Number(document.querySelector('[aria-pressed=true]').innerText),storeId:'5065',captchaToken:'fixture'
  });
  const headers = {storeid:'5065','app-name':'LA','content-type':'application/json'};
  const send=()=>fetch('/v1/la/lineup',{method:'POST',headers,body}).catch(()=>null);
  const responses = await Promise.all([send(),send()]);
  for(const r of responses){
    if(!r?.ok)continue;
    const result=await r.json();
    if(result.myUuId && window.showReceipt){
      history.pushState(null,'','/lineup/success?storeId=5065&code='+result.myUuId+'&name=Jamie');
      await fetch('/v1/la/lineup?uuid='+result.myUuId,{headers}).catch(()=>null);
    }
  }
  document.body.dataset.done='yes';
};
</script></body></html>`;
    const chrome = await createComputerChrome(false);
    t.after(() => chrome.close());
    const start = async (
      options: {
        html?: string;
        current?: () => Promise<boolean>;
        post?: unknown;
        get?: unknown;
        redirect?: boolean;
        patch?: Partial<typeof data>;
      } = {},
    ) => {
      const context = await chrome.browser.newContext({
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const stats = { submitted: 0, lookups: 0, confirmed: 0, checks: 0, frames: 0, extra: [] as string[] };
      await context.route('**/*', async (route, req) => {
        const text = (body: string) => route.fulfill({ contentType: 'text/html', body });
        if (req.url() === url && req.method() === 'GET') return text(options.html ?? html);
        if (req.url() === frame || req.url() === challenge) {
          stats.frames++;
          return text('<body>offline</body>');
        }
        if (req.url() === joinUrl && req.method() === 'POST') {
          stats.submitted++;
          await delay(50);
          if (options.redirect) return route.fulfill({ status: 307, headers: { location: '/v1/la/replay' } });
          return route.fulfill({ json: options.post ?? entry });
        }
        if (req.url() === lookupUrl && req.method() === 'GET') {
          stats.lookups++;
          if (req.headers().referer?.includes('Jamie')) stats.extra.push('contact referrer');
          return route.fulfill({ json: options.get ?? entry });
        }
        stats.extra.push(req.method() + ' ' + new URL(req.url()).pathname);
        return route.abort();
      });
      const page = await context.newPage();
      const ready = prepareSnappyLive(
        page,
        { ...data, ...options.patch },
        async () => {
          stats.checks++;
          return options.current ? options.current() : true;
        },
        async () => {
          stats.confirmed++;
        },
      );
      const button = page.locator('button[type=submit]');
      const tap = async () => {
        await button.click();
        await page.locator('body[data-done=yes]').waitFor({ state: 'attached', timeout: 1800 });
        const finishObservations = await ready;
        await finishObservations();
      };
      return { ready, page, stats, button, tap, close: () => context.close() };
    };
    await t.test(
      'prefills only, blocks scripted clicks and unrelated requests, observes one verified receipt',
      async () => {
        const { page, button, ready, stats, tap, close } = await start();
        await ready;
        assert.equal(await page.locator('#mobile').inputValue(), '6045550100');
        assert.equal(await page.locator('#name').inputValue(), data.name);
        assert.equal(await page.locator('[aria-pressed=true]').innerText(), '5');
        await button.evaluate((el) => (el as HTMLButtonElement).click());
        await page.evaluate(async (src) => {
          await fetch('/v1/la/lineup?uuid=fiction').catch(() => {});
          await fetch('/v1/la/lineup', { method: 'DELETE' }).catch(() => {});
          const frame = document.createElement('iframe');
          frame.src = src;
          document.body.append(frame);
        }, challenge);
        await page.frameLocator('iframe[src*="bframe"]').locator('body').waitFor({ state: 'attached' });
        assert.deepEqual(stats, { submitted: 0, lookups: 0, confirmed: 0, checks: 1, frames: 2, extra: [] });
        await tap();
        assert.deepEqual(stats, { submitted: 1, lookups: 0, confirmed: 1, checks: 2, frames: 2, extra: [] });
        await close();
      },
    );
    await t.test(
      'accepts the official status read only for this receipt and once across same-page navigation',
      async () => {
        for (const [post, get, count] of [
          [entry, entry, 1],
          [{ myLineupCode: 'A1', myUuId: 'fixture-123' }, entry, 1],
          [{ myLineupCode: 'A1', myUuId: 'fixture-123' }, { ...entry, myLineupCode: 'B2' }, 0],
        ] as const) {
          const { ready, page, stats, tap, close } = await start({ post, get });
          await ready;
          await page.evaluate(() => {
            Object.assign(window, { showReceipt: true });
          });
          await tap();
          assert.equal(stats.submitted, 1);
          assert.equal(stats.lookups, 1);
          assert.equal(stats.confirmed, count);
          assert.deepEqual(stats.extra, []);
          await close();
        }
      },
    );
    await t.test('does not follow a 307 redirect or accept conflicting receipt data', async () => {
      for (const options of [
        { redirect: true },
        { post: { ...entry, numberOfGuests: 7 } },
        { post: { ...entry, status: 'CANCELLED' } },
      ]) {
        const { ready, page, stats, tap, close } = await start(options);
        await ready;
        const redirects: string[] = [];
        page.on('request', (r) => {
          if (r.redirectedFrom()) redirects.push(r.method());
        });
        await tap();
        assert.deepEqual(redirects, []);
        assert.equal(stats.submitted, 1);
        assert.equal(stats.confirmed, 0);
        await close();
      }
    });
    await t.test(
      'cancellation, forged field, unsolicited POST or changed terms cannot dispatch',
      async () => {
        let current = true;
        for (const options of [
          { current: async () => current },
          {
            html: html.replace("telephone:document.querySelector('#mobile').value", "telephone:'6045550199'"),
          },
          { html: html.replace("storeId:'5065'", "storeId:'2979'") },
          { html: html.replace("captchaToken:'fixture'", "captchaToken:'fixture',extra:'x'") },
        ]) {
          const { ready, stats, tap, close } = await start(options);
          await ready;
          current = false;
          await tap();
          assert.equal(stats.submitted, 0);
          assert.equal(stats.confirmed, 0);
          await close();
        }
        const { ready, page, stats, close } = await start();
        await ready;
        await page.evaluate(() => document.querySelector('form')!.requestSubmit());
        await page.locator('body[data-done=yes]').waitFor({ state: 'attached', timeout: 1800 });
        assert.equal(stats.submitted, 0);
        await close();
      },
    );
    await t.test('rejects altered terms and unrelated navigation after prefill', async () => {
      const { ready, page, stats, button, close } = await start();
      await ready;
      await page.locator('form p').evaluate((el) => {
        el.textContent = 'New terms';
      });
      await button.click();
      assert.equal(await page.locator('body').getAttribute('data-done'), null);
      await assert.rejects(page.goto('https://other.invalid/'));
      assert.equal(stats.submitted, 0);
      assert.deepEqual(stats.extra, []);
      await close();
    });
    await t.test(
      'rejects stale fingerprint, wrong store, missing approval and incompatible forms',
      async () => {
        for (const options of [
          { patch: { fingerprint: 'a'.repeat(64) } },
          { patch: { url: burnaby } },
          { patch: { phone: 'not a number' } },
          { current: async () => false },
          { html: html.replace('offers, and promotions', 'different terms') },
        ]) {
          const { ready, stats, close } = await start(options);
          await assert.rejects(ready, /Waitlist handoff unavailable/);
          assert.equal(stats.submitted, 0);
          await close();
        }
      },
    );
    assert.deepEqual(nodeReads, [url, frame]);
  },
);
