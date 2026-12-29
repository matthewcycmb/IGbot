import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectForm,
  inspectPublishedForm,
  submitForm,
  validFormURL,
  validFormValue,
  type FormSpec,
  type FormValues,
} from '../src/server/request-form';
import type { documentHtml } from '../src/server/public-document';

// The transport is always a fixture. No DNS, model calls or real guest data.
const spec: FormSpec = { label: 'Cafe', url: 'https://cafe.example/waitlist', button: 'Join waitlist' };
const id = 'fixture-request_012';
const guest = { email: 'guest+test@example.org', phone: '+16045550100', partySize: '3' };
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cafe</title></head>
<body><main><h1>Join our waitlist</h1>
<form action="/waitlist" method="POST">
<label>Party size<input name="party_size" type="number" min="1" max="8" required></label>
<label>Name (optional)<input name="name" type="text" autocomplete="name"></label>
<label>Email address<input name="email" type="email" required></label>
<label>Phone<input name="phone" type="tel" required="required"></label>
<button type="submit">Join waitlist</button>
</form></main></body></html>`;

test('public tools must agree with the requested action, visible form and exact page', async () => {
  const page = html
    .replace('Join our waitlist', 'Cafe')
    .replace('<form ', '<form toolname="join_waitlist" tooldescription="Join the waitlist." toolautosubmit ');
  const good = await inspectPublishedForm(spec.url, spec.button, page);
  assert(good);
  assert.deepEqual(good.spec, { ...spec, published: true });
  assert.deepEqual(good.fields, ['partySize', 'email', 'phone']);
  assert.equal(await inspectPublishedForm(spec.url, 'Sign up', page), undefined);
  for (const change of [
    page.replace('toolautosubmit', ''),
    page.replace('toolautosubmit', 'toolautosubmit="false"'),
    page.replace('join_waitlist', 'sign_up'),
    page.replace('Join the waitlist.', 'Agree to marketing.'),
    page.replace('Join waitlist', 'Sign up'),
    page.replace('action="/waitlist"', 'action="/different"'),
    page.replace('action="/waitlist"', 'action="https://other.example/waitlist"'),
    page.replace('<h1>Cafe', '<h1>Send password'),
    page.replace('<h1>Cafe', '<h1>Cove Dental'),
    page.replace('<h1>Cafe', '<h1>Big deposit required'),
    page.replace('</form>', 'By joining you agree to texts</form>'),
    page.replace('</form>', '<input type="hidden" name="extra"></form>'),
    page.replace('</form>', '<input name="password" required></form>'),
    page.replace('tel" required="required"', 'tel"').replace('type="email" required', 'type="email"'),
    page + '<script></script>',
    page + '<form></form>',
    html,
  ])
    assert.equal(await inspectPublishedForm(spec.url, spec.button, change), undefined, change);
  for (const host of ['cal.com', 'example.setmore.com', 'www.opentable.ca', 'gosnappy.io']) {
    assert.equal(await inspectPublishedForm('https://' + host + '/waitlist', spec.button, page), undefined);
  }
  await assert.rejects(inspectForm(spec, async () => page));
  let dispatched = false;
  const changed = await submitForm(good.spec, good.fingerprint, guest, id, async (_url, post) => {
    dispatched ||= !!post;
    return page.replace('max="8"', 'max="7"');
  });
  assert.equal(changed, 'failed');
  assert.equal(dispatched, false);
});

test('only required values go to the approved path once and only after a fresh inspection', async () => {
  const calls: string[] = [];
  const transport: typeof documentHtml = async (url, post) => {
    assert.equal(url.href, spec.url);
    calls.push(post ? 'POST' : 'GET');
    if (!post) return html;
    assert.equal(post.id, id);
    assert.equal(post.approval.dispatched, false);
    assert(post.approval.expires > Date.now());
    assert.equal(post.body, 'party_size=3&email=guest%2Btest%40example.org&phone=%2B16045550100');
    post.approval.dispatched = true;
    return '<output>Confirmed ' + id + '</output>';
  };
  const inspection = await inspectForm(spec, transport);
  assert.deepEqual(inspection.fields, ['partySize', 'email', 'phone']);
  assert.deepEqual(inspection.partySize, { min: 1, max: 8 });
  assert.deepEqual(calls, ['GET']);
  assert.equal(await submitForm(spec, inspection.fingerprint, guest, id, transport), 'confirmed');
  assert.deepEqual(calls, ['GET', 'GET', 'POST']);
});

const date = '<label>Date<input type="date" name="date" min="2096-02-28" max="2096-03-02" required></label>';
const time = '<label>Time<input type="time" name="time" min="09:00" max="18:00" required></label>';
const service = '<label>Service<input name="service" type="text" required></label>';
const appointment: FormSpec = {
  label: 'Studio',
  url: 'https://studio.example/book',
  button: 'Book appointment',
};
function booking(body: string, button = appointment.button) {
  return '<form method="post">' + body + '<button>' + button + '</button></form>';
}

test('appointment submits exactly the chosen service, date and local time, omitting optional details', async () => {
  const chosen = { service: 'Haircut & style', date: '2096-02-29', time: '14:15' };
  let posts = 0;
  const transport: typeof documentHtml = async (_url, post) => {
    if (!post) return booking(service + date + time + '<label>Phone<input type="tel" name="phone"></label>');
    posts++;
    assert.deepEqual(Object.fromEntries(new URLSearchParams(post.body)), chosen);
    post.approval.dispatched = true;
    return '<output>Confirmed ' + id + '</output>';
  };
  const first = await inspectForm(appointment, transport);
  assert.deepEqual(first.fields, ['service', 'date', 'time']);
  assert.equal(first.partySize, undefined);
  assert.deepEqual(first.date, { min: '2096-02-28', max: '2096-03-02' });
  assert.deepEqual(first.time, { min: '09:00', max: '18:00' });
  for (const change of [
    { date: '2095-02-29' },
    { date: '2096-03-03' },
    { date: '2096-2-1' },
    { date: '2096-02-27' },
    { time: '12:60' },
    { time: '25:15' },
    { time: '19:45' },
    { time: '08:45' },
    { time: '09:00:00' },
    { service: 'verification code' },
    { service: 'a@b.example' },
    { service: '123456' },
    { service: 'unknown\nsubmit' },
  ])
    assert.equal(
      await submitForm(appointment, first.fingerprint, { ...chosen, ...change }, id, transport),
      'failed',
    );
  assert.equal(posts, 0);
  assert.equal(await submitForm(appointment, first.fingerprint, chosen, id, transport), 'confirmed');
  assert.equal(posts, 1);
});

test('slot limits expose only the bounds actually required by the operator', async () => {
  const oneSided = await inspectForm(appointment, async () =>
    booking(date.replace(' max="2096-03-02"', '') + time.replace(' min="09:00"', '')),
  );
  assert.deepEqual(oneSided.date, { min: '2096-02-28' });
  assert.deepEqual(oneSided.time, { max: '18:00' });
  const unbounded = await inspectForm(appointment, async () =>
    booking((date + time).replaceAll(/ (?:min|max)="[^"]+"/g, '')),
  );
  assert(!Object.hasOwn(unbounded, 'date'));
  assert(!Object.hasOwn(unbounded, 'time'));
});

test('reservation respects the actual party range and rejects a changed slot before dispatch', async () => {
  const reserve: FormSpec = { ...spec, button: 'Reserve' };
  const chosen = { date: '2096-03-02', time: '18:00', partySize: '4' };
  let source = booking(
    date + time + '<input name="party_size" type="number" min="2" max="12" required>',
    reserve.button,
  );
  let posts = 0;
  const transport: typeof documentHtml = async (_url, post) => {
    if (!post) return source;
    posts++;
    post.approval.dispatched = true;
    return '<output>Confirmed ' + post.id + '</output>';
  };
  const first = await inspectForm(reserve, transport);
  assert.deepEqual(first.fields, ['date', 'time', 'partySize']);
  assert.deepEqual(first.partySize, { min: 2, max: 12 });
  assert.equal(
    await submitForm(reserve, first.fingerprint, { ...chosen, partySize: '1' }, id, transport),
    'failed',
  );
  source = source.replace('18:00', '19:00');
  assert.equal(await submitForm(reserve, first.fingerprint, chosen, id, transport), 'failed');
  assert.equal(posts, 0);
  const second = await inspectForm(reserve, transport);
  assert.equal(await submitForm(reserve, second.fingerprint, chosen, id, transport), 'confirmed');
  assert.equal(posts, 1);
});

test('no booking without two required slot controls, coherent bounds and a fee-free form', async () => {
  for (const button of ['Book appointment', 'Reserve'] as const) {
    for (const fields of [
      '',
      date,
      time,
      date.replace('required', '') + time,
      date + time.replace('required', ''),
      date + time.replace('type="time"', 'type="text"'),
      date.replace('2096-03-02', '2096-02-11') + time,
      date.replace('2096-03-02', '2096-02-35') + time,
      date + time.replace('18:00', '25:00'),
      date + time + '<input name="party_size" type="number" min="8" max="2" required>',
      date + time + '<p>Non-refundable deposit required.</p>',
      date + time + '<p>Payment at booking</p>',
    ])
      await assert.rejects(inspectForm({ ...appointment, button }, async () => booking(fields, button)));
  }
  await assert.rejects(inspectForm(spec, async () => booking(date + time, spec.button)));
});

test('sign-up forms can ask for a single required detail and omit optional contacts', async () => {
  const signup: FormSpec = { ...spec, button: 'Sign up' };
  const transport: typeof documentHtml = async (_url, post) => {
    if (!post)
      return '<form method="post"><input name="full_name" required><input type="email" name="email"><button>Sign up</button></form>';
    post.approval.dispatched = true;
    assert.equal(new URLSearchParams(post.body).get('full_name'), 'Renée Li');
    assert.equal(new URLSearchParams(post.body).size, 1);
    return '<output>Confirmed ' + id + '</output>';
  };
  const { fields, fingerprint } = await inspectForm(signup, transport);
  assert.deepEqual(fields, ['name']);
  assert.equal(await submitForm(signup, fingerprint, { name: 'Renée Li' }, id, transport), 'confirmed');
});

test('only fixed public HTTPS endpoints can be inspected', async () => {
  let visits = 0;
  for (const url of [
    'http://cafe.example/waitlist',
    'https://cafe.example:444/waitlist',
    'https://login.cafe.example/',
    'https://cafe.example/../waitlist',
    'https://cafe.example/waitlist?x=1',
    'https://cafe.example/waitlist#x',
    'https://a:b@cafe.example/',
    'https://127.0.0.1/waitlist',
    'https://[::1]/waitlist',
    'https://host.local/waitlist',
  ]) {
    assert.equal(validFormURL(url), false, url);
    await assert.rejects(
      inspectForm({ ...spec, url }, async () => {
        visits++;
        return html;
      }),
    );
  }
  assert.equal(visits, 0);
});

test('ambiguous, credential, payment, marketing and unsupported form controls fail before prompting', async () => {
  for (const source of [
    html.replace('/waitlist', '/other'),
    html.replace('/waitlist', 'https://other.example/waitlist'),
    html.replace('method="POST"', 'method="GET"'),
    html.replace('type="submit"', 'formaction="/other"'),
    html.replace('name="email"', 'name="email" form="other"'),
    html.replace('name="phone"', 'name="phone" disabled'),
    html.replace('type="tel"', 'type="password"'),
    html.replace('type="tel"', 'type="tel" autocomplete="one-time-code"'),
    html.replace('type="email"', 'type="email" placeholder="Card number"'),
    html.replace('type="email"', 'type="email" name="other"'),
    html.replace('Join waitlist', 'Sign up'),
    html.replace('</form>', '<input type="checkbox" name="marketing"></form>'),
    html.replace('</form>', '<input type="hidden" value="secret"></form>'),
    html.replace('</form>', '<input name="address" required></form>'),
    html.replace('</form>', '<input name="full_name" required></form>'),
    html + '<p>By joining you agree to receive promotional texts.</p>',
    html + '<p>Payment required</p>',
    html + '<form></form>',
    html + '<button>Join waitlist</button>',
    html + '<script>bad()</script>',
    html + '<base href="https://other.example">',
    html + '<div>'.repeat(65),
    html + ' '.repeat(132000),
  ])
    await assert.rejects(
      inspectForm(spec, async () => source),
      /Unsupported form/,
    );
});

test('a change of terms, fields, destination or operator label invalidates the approval', async () => {
  const { fingerprint } = await inspectForm(spec, async () => html);
  for (const [changed, source] of [
    [spec, html.replace('type="text"', 'type="text" required')],
    [spec, html.replace('max="8"', 'max="6"')],
    [spec, html.replace('</form>', '<p>No fee</p></form>')],
    [{ ...spec, url: 'https://different.example/waitlist' }, html],
    [{ ...spec, label: 'Another Cafe' }, html],
  ] as const) {
    let posts = 0;
    const result = await submitForm(changed, fingerprint, guest, id, async (_url, post) => {
      if (post) posts++;
      return source;
    });
    assert.equal(result, 'failed');
    assert.equal(posts, 0);
  }
});

test('missing, extra and invalid details cause no POST', async () => {
  const { fingerprint } = await inspectForm(spec, async () => html);
  const invalid: FormValues[] = [
    { phone: guest.phone, partySize: guest.partySize },
    { ...guest, name: 'Extra Person' },
    { ...guest, phone: '1234' },
    { ...guest, email: 'wrong' },
    { ...guest, partySize: '10' },
    { ...guest, partySize: '0' },
    { ...guest, email: 'guest@example.org\nhello' },
  ];
  assert.equal(validFormValue('name', 'Access\ncode'), false);
  assert.equal(validFormValue('phone', '1234567891234567'), false);
  let posts = 0;
  for (const values of invalid) {
    const result = await submitForm(spec, fingerprint, values, id, async (_url, post) => {
      if (post) posts++;
      return html;
    });
    assert.equal(result, 'failed');
  }
  assert.equal(posts, 0);
});

test('no automatic retry or success claim after a dispatch without a matching receipt', async () => {
  const { fingerprint } = await inspectForm(spec, async () => html);
  for (const receipt of [
    '',
    '<output>Confirmed different-id</output>',
    'Confirmed ' + id,
    '<output>Confirmed ' + id + '</output><p>Payment failed</p>',
    '<title>Reservation rejected</title><output>Confirmed ' + id + '</output>',
    '<output hidden>Confirmed ' + id + '</output>',
  ]) {
    let posts = 0;
    const result = await submitForm(spec, fingerprint, guest, id, async (_url, post) => {
      if (!post) return html;
      posts++;
      post.approval.dispatched = true;
      if (!receipt) throw Error('timeout');
      return receipt;
    });
    assert.equal(result, 'unknown');
    assert.equal(posts, 1);
  }
});

test('published services keep the merchant clock and reject sensitive later answers before sending', async () => {
  const page = `<meta name="hugo-guest-timezone" content="America/Toronto"><h1>Cove Studio</h1>
    <form method="post" toolname="book_appointment" tooldescription="Book an appointment" toolautosubmit>
      <input type="date" name="date" required><input type="time" name="time" required>
      <input type="email" name="email" required><input name="service" required><button>Book appointment</button>
    </form>`;
  const link = 'https://www.samplecafe.ca/appointment';
  const form = await inspectPublishedForm(link, 'Book appointment', page);
  assert(form);
  assert.equal(form.spec.publishedZone, 'America/Toronto');
  for (const change of [
    page.replace('America/Toronto', 'unknown/time'),
    page.replace('<h1>', '<meta name="hugo-guest-timezone" content="America/Vancouver"><h1>'),
  ])
    assert.equal(await inspectPublishedForm(link, 'Book appointment', change), undefined);
  const values = { date: '2029-05-21', time: '15:00', email: guest.email, service: 'dental exam' };
  let posts = 0;
  const refused = await submitForm(form.spec, form.fingerprint, values, id, async (_url, post) => {
    if (post) posts++;
    return page;
  });
  assert.equal(refused, 'failed');
  assert.equal(posts, 0);
});
