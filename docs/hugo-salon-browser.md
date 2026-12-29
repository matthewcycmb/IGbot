# Haircut bookings through Browserbase and Stagehand

Use this adapter for a salon that has agreed to the form and receipt contract below. Each location has its own public HTTPS booking page. A search result or a link in a DM cannot add a location. Square locations use the separate Square adapter.

## Server configuration

Enable `HUGO_WEB_ENABLED=1`. Set `BROWSERBASE_API_KEY` and `BROWSERBASE_PROJECT_ID` on the worker using a dedicated Browserbase project. Configure `HUGO_SALON_VENUES` as a JSON array. The following fixture uses a reserved domain.

```json
[
  {
    "id": "test-cuts",
    "name": "Test Cuts",
    "area": "Vancouver",
    "url": "https://salon.example/book",
    "durationMinutes": 30,
    "currency": "CAD",
    "timeZone": "America/Vancouver"
  }
]
```

Keep the credentials server-side and disable Playwright and Node debug logging. Leave the existing restaurant and Snappy settings unchanged. A configured browser is a readiness check for settings only. It cannot establish that a vendor account is funded or a merchant is currently reachable.

## Read-only availability

Hugo requests `GET /book?date=2099-01-02` for the local date of the requested window. The handler should return available start times for that date without holding any appointments. Serve HTTP 200 UTF-8 HTML under 128 KiB. Return the same form with an empty fieldset when there are no openings.

```html
<h1>Test Cuts, Vancouver · Haircut · 2099-01-02 · 30 min · America/Vancouver</h1>
<p>Pay at the salon. No deposit, booking fee, cancellation fee or no-show fee.</p>
<form method="post" action="/book">
  <fieldset>
    <label>
      <input type="radio" name="slot" value="abc" />
      <time datetime="2099-01-02T15:00:00-07:00">3:00 PM</time> · CAD $35.00
    </label>
  </fieldset>
  <label>Name <input name="name" required /></label>
  <label>Phone <input type="tel" name="phone" required /></label>
  <button type="submit">Book haircut</button>
</form>
```

Match the heading, terms, fields and visible text. Provide at most 64 enabled radio labels. Slot IDs start with a letter or digit and may contain ASCII letters, digits, hyphens and underscores, up to 64 characters. Show an exact currency and price between $1 and $1,000. Use the agreed service duration and the venue's actual time zone. The browser accepts only this first-party form with no login, deposit, promotion, tracking script, hidden actions or additional inputs. Do not include customer data on public pages.

For speed, include a full ISO instant with an offset in every `time` element. Hugo loads the page concurrently with a [Browserbase browser session](https://docs.browserbase.com/platform/browser/getting-started/create-browser-session), then checks these slots directly using Playwright. The worker pins validated public IPv4 addresses and requires TLS, no redirects and no cookies. It relays the page to a new offline browser context with JavaScript and service workers disabled. Each operation uses a fresh US West session with [domain restrictions](https://docs.browserbase.com/platform/browser/security/allowed-domains), recording and logging disabled, and a 60-second lifetime.

If the page only has human-readable labels such as `3 PM for CAD $35`, Hugo can [attach Stagehand](https://docs.stagehand.dev/v3/api-reference/python/start-a-new-browser-session) and [extract the time and price](https://docs.stagehand.dev/v3/api-reference/python/extract-data-from-the-page) from the fieldset. This happens only when no structured slot fits the requested window. The hosted API uses [Browserbase Model Gateway](https://docs.stagehand.dev/v3/configuration/models) with automatic model selection. Browser sessions and model usage can incur charges. Set `HUGO_SALON_STAGEHAND=0` to disable extraction. The Stagehand v3 API is marked alpha in its [OpenAPI definition](https://docs.stagehand.dev/v3/openapi.json).

The model gets access to the public availability page. Hugo checks each proposed price, currency and local time against its exact visible label before showing an offer. Stagehand has no action path. It receives no guest details, booking receipts or chat transcript.

## Booking and confirmation

A fresh browser reloads the form and rechecks the location, date, slot ID, time, duration, currency, price and fee terms. Playwright selects the radio, fills placeholder contact information and clicks the booking button offline. Hugo checks the exact form destination and encoded body. The worker must successfully claim this action once before any customer data can be submitted.

Only the worker sends a real `POST /book` to the configured origin, with content type `application/x-www-form-urlencoded`. The literal fields for the sample are shown decoded below. Replace the sample guest information and request UUID per booking.

```text
venue=test-cuts
service=haircut
slot=abc
start=2099-01-02T22:00:00.000Z
minutes=30
currency=CAD
price_cents=3500
request_id=4709aaac-3e06-444d-840e-8627df962873
name=Lee Wilson
phone=+16045550199
```

The merchant must enforce uniqueness on the matching `Idempotency-Key` header and `request_id`. Atomically recheck the entire offer before reserving. Never substitute another appointment or charge the customer. Return this exact UTF-8 HTML shape on HTTP 200 after booking succeeds. The reference in `output` must be a unique code containing 1–64 ASCII letters, digits, hyphens or underscores.

```html
<h1>
  Confirmed test-cuts haircut abc 2099-01-02T22:00:00.000Z 30 CAD 3500 4709aaac-3e06-444d-840e-8627df962873
</h1>
<output>HAIR-72</output>
```

A missing, changed or ambiguous receipt after dispatch leaves the result uncertain. Check directly with the shop before attempting another reservation. Hugo cannot safely infer success from the button click.

## Verification

Run `node --import tsx --test tests/table-browser.test.ts tests/salon-browser.test.ts`. The browser case needs local Google Chrome or Playwright Chromium. It launches an isolated browser and mocks DNS, merchant HTTPS, Browserbase and Stagehand. It exercises in-browser selection and submission, cross-checks contact isolation, and rejects changed terms, altered offers, wrong receipts and ungrounded model responses. These tests create no reservations and do not establish live provider availability.
