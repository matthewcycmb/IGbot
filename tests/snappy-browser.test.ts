import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { snappyPartyLimit } from '../src/server/big-way';
import { confirmedSnappyReceipt, inspectSnappy, submitSnappy } from '../src/server/snappy-browser';

const url = 'https://gosnappy.io/lineup/?force=true&storeId=5065';
const street = '2929 Barnet Hwy';
const values = { partySize: '1', name: 'Jamie Test', phone: '604-555-0100' };
const notice = { kind: 'mobile-after-notice', promptId: 'offline-disclosure-id' } as const;
const active = { status: 'ACTIVE', myUuId: 'fixture-123', myLineupCode: 'A1', numberOfGuests: 1 };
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
      if (target === 'https://gosnappy.io/v1/la/lineup' && init.method === 'POST') {
        assert.doesNotMatch(
          Buffer.from(init.body as Uint8Array).toString(),
          /offline-disclosure-id|mobile-after-notice/,
        );
        posts.push(JSON.parse(Buffer.from(init.body as Uint8Array).toString()));
        return Response.json(receipt);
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
