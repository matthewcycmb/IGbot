import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium, type BrowserContextOptions, type Page } from 'playwright';
import { setmoreShop, setmoreSlotURL } from '../src/server/salon-setmore';
import { bookSetmoreGuest } from '../src/server/setmore-guest';
import operations from './fixtures/setmore-operations.json';

const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((path) =>
  existsSync(path),
);
const start = '2099-01-02T22:00:00.000Z';
const slot = { start, id: String(Date.parse(start)), priceCents: 2500 };
const contact = { name: 'Alex Example', phone: '+16045550101' };
const handler = 'https://cbphandlers.setmore.com/handlers/graphql?operation=';
const companyId = '1db49ffe-ffc6-4b8d-8388-d50cb00c9694';
const customerId = '00000000-0000-4000-8000-000000000001';
const params = new URL(setmoreShop.url).searchParams;
const booking = {
  companyId,
  customerId,
  brandId: '110003eb-76c1-4b81-a96a-4cdf91bf70fb',
  emailReminder: true,
  messengerReminder: false,
  smsReminder: true,
  fbUserRef: 'IF2YDCYrmP1O8pq0M1thy',
  whatsAppReminder: true,
  isVideoCall: false,
  productIds: [params.get('products')],
  staffId: params.get('staff'),
  startDateTime: slot.start,
  endDateTime: new Date(Date.parse(slot.start) + 30 * 60000).toISOString(),
  title: 'Hair Cut with Alex',
  notes: '',
  slotTimeZone: 'America/Vancouver',
  source: 'Custom Booking Page',
};

const confirmed = {
  __typename: 'ServiceBooking',
  id: 'booking-1',
  confirmationId: 'SM-1234',
  companyId,
  staff: { id: booking.staffId },
  service: { id: booking.productIds[0] },
  startDateTime: booking.startDateTime,
  endDateTime: booking.endDateTime,
  slotTimeZone: booking.slotTimeZone,
  isDeleted: false,
  isVideoCall: false,
  cost: 25,
};
const detailsURL = setmoreSlotURL(slot)!;
const receiptURL = new URL(
  '/book?step=confirmation&type=service&confirmed=SM-1234&browserSessionKey=abcdef0123456789ghijk',
  detailsURL,
).href;
const location =
  '<h1>100 stars Barber shop & Salon</h1><p>#403-100 schoolhouse st Coquitlam, British Columbia V3K6V9</p>';
const calendar = `${location}
<div>Hair Cut With Alex $25 Total to pay $25</div>
<table><tr><td data-day="2099-01-02"><button type="button" onclick="this.parentElement.setAttribute('aria-selected','true')">2</button></td></tr></table>
<p>Friday 2 January</p><a data-component="button-link" href="${detailsURL}">3:00 PM</a>`;
const summary = `${location}
<div>Summary</div><div>Summary</div><div>Hair Cut With Alex $25</div>
<div>Friday 2 January 2099</div><div>3:00 PM</div><div>Total to pay $25</div>`;
const receipt = summary + '<h1>Booking confirmed!</h1><p>Booking ID: SM-1234</p>';
const guest = `${summary}
<button type="button" onclick="
  history.replaceState(null,'',location.href+'&browserSessionKey=abcdef0123456789ghijk');
  this.remove();
  document.getElementById('userDetails').hidden=false
">Continue as guest</button>
<form id="userDetails" hidden>
<h2>Your details</h2>
<label>Full Name * <input type="text" name="name" id="name"></label>
<div>Phone *</div><div>Country code * , +1</div>
<button type="button">+1</button>
<label>Phone number *<input id="phone-number" name="phoneNumber" type="tel"></label>
<label>Email <input type="email" id="email" name="email"></label>
<label>Comments <textarea id="comments" name="comments"></textarea></label>
<button data-testid="user-details-submit-button" form="userDetails" type="submit">Confirm</button>
<div>Cancellation policy: You can cancel or reschedule up to 1 hour before the appointment time.</div>
<div>Additional information: When booking with 100 stars Barber shop & Salon, you may receive appointment-specific communication from Setmore. This includes confirmations, receipts and reminders via email.</div>
</form>
<script>
document.addEventListener('input',()=>console.log('form-input'));
async function post(operationName,query,variables){
 const r=await fetch('${handler}'+operationName,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operationName,query,variables})});
 if(!r.ok)throw Error();
 return (await r.json()).data;
}
document.addEventListener('submit',async e=>{
 e.preventDefault();
 console.log('form-submit');
 try {
  const form=new FormData(e.target);
  const [firstName,lastName]=form.get('name').split(' ');
  const phoneNumber=form.get('phoneNumber').replace(/[^0-9]/g,'');
  const user=await post('CreateCustomer',${JSON.stringify(operations.CreateCustomer)},{
   companyId:'${companyId}',phoneNumber,phoneNumberCountryCode:'+1',e164PhoneNumber:'+1'+phoneNumber,
   firstName,lastName,customFields:[],email:form.get('email'),country:'CA',birthday:null
  });
  const booked=await post('CreateBookings',${JSON.stringify(operations.CreateBookings)},{
   ...${JSON.stringify(booking)},customerId:user.createCustomer.id,notes:form.get('comments')
  });
  const id=booked.createBookings.bookings[0].confirmationId;
  location.href='/book?step=confirmation&type=service&confirmed='+encodeURIComponent(id)+'&browserSessionKey=abcdef0123456789ghijk';
 } catch {
  document.body.textContent='Booking failed';
 }
});
</script>`;

test(
  'Setmore guest checkout reopens only the quoted slot and checks it before using any contact fields',
  {
    skip: (!chrome && !existsSync(chromium.executablePath())) || !!process.env.DEBUG,
  },
  async (t) => {
    const id = '1282758f-be9e-4754-89ca-b728a052b92c';
    const env = {
      HUGO_SETMORE_GUEST: '1',
      HUGO_CONCIERGE: '1',
      HUGO_SALON_SETMORE: '1',
      HUGO_WEB_ENABLED: '1',
      BROWSERBASE_API_KEY: 'fixture-browserbase-key',
      BROWSERBASE_PROJECT_ID: id,
    };
    const old = { ...process.env };
    Object.assign(process.env, env);
    t.after(() => {
      for (const key of Object.keys(env)) {
        if (old[key] === undefined) delete process.env[key];
        else process.env[key] = old[key];
      }
    });
    const browser = await chromium.launch({
      channel: chrome ? 'chrome' : undefined,
      headless: true,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    t.after(() => browser.close());
    const api = 'https://api.browserbase.com/v1/sessions';
    const unexpected: string[] = [];
    let opened = 0,
      released = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (url === api + '/' + id) {
        released++;
        return Response.json({});
      }
      if (url !== api) unexpected.push(url);
      assert.equal(url, api);
      const settings = JSON.parse(String(init.body)).browserSettings;
      assert.deepEqual(settings.allowedDomains, ['setmore.com']);
      assert.equal(settings.recordSession, false);
      assert.equal(settings.logSession, false);
      assert.equal(settings.solveCaptchas, false);
      opened++;
      return Response.json({
        id,
        projectId: id,
        status: 'RUNNING',
        keepAlive: false,
        region: 'us-west-2',
        connectUrl: 'wss://connect.browserbase.com/?sessionId=' + id,
      });
    });
    let html = guest,
      slots = calendar,
      receiptPage = receipt;
    const events: string[] = [];
    let dropBooking = false;
    const writes: unknown[] = [];
    t.mock.method(chromium, 'connectOverCDP', async () => {
      const pages: Page[] = [];
      return {
        async newPage(opts: BrowserContextOptions) {
          const page = await browser.newPage({ ...opts, offline: true });
          pages.push(page);
          page.on('console', (msg) => {
            if (msg.text().startsWith('form-')) events.push(msg.text());
          });
          page.on('request', (r) => {
            if (r.method() === 'POST' && r.url() === handler + 'CreateBookings') {
              // Give the fixture time to try navigating while the independent
              // reader is still waiting for a slow cloud browser round trip.
              const read = r.response.bind(r);
              r.response = async () => {
                const response = await read();
                if (response) {
                  const json = response.json.bind(response);
                  response.json = async () => {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    const value = await json();
                    events.push('booking-read');
                    return value;
                  };
                }
                return response;
              };
            }
            if (r.method() === 'GET' && r.url() === setmoreShop.url) events.push('calendar');
            else if (r.method() === 'GET' && r.url() === detailsURL) events.push('details');
            else if (r.method() === 'GET' && r.url() === receiptURL) events.push('receipt');
            else if (
              !['POST', 'OPTIONS'].includes(r.method()) ||
              ![handler + 'CreateCustomer', handler + 'CreateBookings'].includes(r.url())
            )
              unexpected.push(r.method() + ' ' + r.url());
          });
          await page.route(setmoreShop.url, (r) => r.fulfill({ contentType: 'text/html', body: slots }));
          await page.route(detailsURL, (r) => r.fulfill({ contentType: 'text/html', body: html }));
          await page.route(receiptURL, (r) => r.fulfill({ contentType: 'text/html', body: receiptPage }));
          // The adapter installs its own guard last. Only requests it explicitly
          // passes through may reach these offline route handlers.
          await page.route(handler + '*', async (route) => {
            const r = route.request();
            const headers = {
              'access-control-allow-origin': new URL(detailsURL).origin,
              'access-control-allow-methods': 'POST, OPTIONS',
              'access-control-allow-headers': 'Content-Type',
            };
            if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            const operation = r.url().slice(handler.length);
            events.push(operation);
            writes.push(r.postDataJSON());
            if (dropBooking && operation === 'CreateBookings') return route.abort('failed');
            const data =
              operation === 'CreateCustomer'
                ? { createCustomer: { __typename: 'Customer', id: customerId, companyId } }
                : { createBookings: { __typename: 'BookingsCreateSuccess', bookings: [confirmed] } };
            return route.fulfill({ headers, json: { data } });
          });
          return page;
        },
        async close() {
          await Promise.all(pages.map((p) => p.context().close()));
        },
      };
    });
    const rejectClaim = async () => {
      events.push('claim');
      return false;
    };
    const stopped = async () => {
      const result = await bookSetmoreGuest(slot, contact, rejectClaim, async () => true);
      assert.match(result.status, /^(failed|unavailable)$/);
      assert.deepEqual(unexpected, []);
      assert.equal(released, opened);
    };
    process.env.HUGO_SETMORE_GUEST = '0';
    await stopped();
    assert.equal(opened, 0);
    process.env.HUGO_SETMORE_GUEST = '1';
    slots = calendar.replaceAll('$25', '$35');
    await stopped();
    assert.deepEqual(events, ['calendar']);
    slots = calendar;
    for (const [change, page] of Object.entries({
      'guest login required': guest.replace('Continue as guest', 'Sign in'),
      'new price': guest.replaceAll('$25', '$35'),
      'changed total only': guest.replace('Total to pay $25', 'Total to pay $250'),
      'different time': guest.replace('3:00 PM', '3:15 PM'),
      'different barber': guest.replace('With Alex', 'With Sam'),
      'different cancellation policy': guest.replace('1 hour before', '24 hours before'),
      'pre-filled contact': guest.replace('id="name"', 'id="name" value="Another guest"'),
      'card required': guest.replace('</form>', '<label>Payment required <input name="card"></label></form>'),
    })) {
      html = page;
      events.length = 0;
      await stopped();
      assert.deepEqual(events, ['calendar', 'details'], change);
    }
    html = guest;
    events.length = 0;
    await stopped();
    assert.deepEqual(events, ['calendar', 'details', 'claim']);
    const approve = async () => {
      events.push('claim');
      return true;
    };
    events.length = 0;
    const stale = await bookSetmoreGuest(slot, contact, approve, async () => false);
    assert.match(stale.status, /^(failed|unavailable)$/);
    assert.ok(!events.includes('form-input'));
    events.length = 0;
    const revoked = await bookSetmoreGuest(slot, contact, approve, async () => !events.includes('claim'));
    assert.match(revoked.status, /^(failed|unavailable)$/);
    assert.deepEqual(events, ['calendar', 'details', 'claim']);
    assert.deepEqual(writes, []);
    events.length = 0;
    assert.deepEqual(await bookSetmoreGuest(slot, contact, approve, async () => true), {
      status: 'confirmed',
      reference: 'SM-1234',
    });
    const complete = [
      'calendar',
      'details',
      'claim',
      'form-submit',
      'CreateCustomer',
      'CreateBookings',
      'booking-read',
      'receipt',
    ];
    assert.deepEqual(
      events.filter((x) => x !== 'form-input'),
      complete,
    );
    assert.ok(events.indexOf('form-input') > events.indexOf('claim'));
    assert.deepEqual(writes, [
      {
        operationName: 'CreateCustomer',
        query: operations.CreateCustomer,
        variables: {
          companyId,
          country: 'CA',
          birthday: null,
          phoneNumber: '6045550101',
          phoneNumberCountryCode: '+1',
          e164PhoneNumber: contact.phone,
          email: '',
          firstName: 'Alex',
          lastName: 'Example',
          customFields: [],
        },
      },
      { operationName: 'CreateBookings', query: operations.CreateBookings, variables: booking },
    ]);
    const failures = [
      {
        reason: 'extra customer field',
        html: guest.replace('customFields:[]', 'customFields:[],marketing:true'),
        writes: 0,
      },
      {
        reason: 'unexpected customer mutation',
        html: guest.replace('mutation CreateCustomer', 'mutation CreateCustomerExtra'),
        writes: 0,
      },
      {
        reason: 'mismatched operation name',
        html: guest.replace(
          '{operationName,query,variables}',
          "{operationName:'CreateBookings',query,variables}",
        ),
        writes: 0,
      },
      { reason: 'authorization expires after customer', expire: true, writes: 1 },
      {
        reason: 'changed slot at submission',
        html: guest.replace(start, '2099-01-02T22:15:00.000Z'),
        writes: 1,
      },
      {
        reason: 'extra booking field',
        html: guest.replace("notes:form.get('comments')", "notes:form.get('comments'),addOns:['extra']"),
        writes: 1,
      },
      {
        reason: 'changed booking mutation body',
        html: guest.replace('createBookings( data:', 'otherOperation { id } createBookings( data:'),
        writes: 1,
      },
      { reason: 'receipt differs from response', receipt: receipt.replace('SM-1234', 'SM-9999'), writes: 2 },
      { reason: 'lost response', drop: true, writes: 2 },
    ];
    for (const failure of failures) {
      const { reason } = failure;
      html = failure.html ?? guest;
      receiptPage = failure.receipt ?? receipt;
      dropBooking = !!failure.drop;
      writes.length = events.length = 0;
      const current = async () => !failure.expire || writes.length === 0;
      const result = await bookSetmoreGuest(slot, contact, approve, current);
      assert.deepEqual(result, { status: failure.writes ? 'uncertain' : 'failed' }, reason);
      assert.deepEqual(
        events.filter((x) => x !== 'form-input'),
        failure.receipt ? complete : complete.slice(0, 4 + failure.writes),
        reason,
      );
      assert.equal(writes.length, failure.writes, reason);
    }
    assert.deepEqual(unexpected, []);
    assert.equal(released, opened);
  },
);
