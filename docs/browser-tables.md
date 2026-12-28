# Browser reservations

Hugo can use a fresh Chrome session to fill a restaurant's own booking form. The venue must authorize automation, serve its own HTML, use Vancouver time, support the form below and deduplicate submissions by request ID. This connector starts disabled. A listing in a restaurant search does not grant booking access.

## Operator setup

For the default local browser, install Google Chrome on the bot host. Keep the existing server-only `APP_SECRET` of at least 32 characters. Set `IGBOT_BROWSER_TABLES` in the private server environment with a consenting diner's contact details and the exact approved venues. For example, this fictional configuration uses a reserved domain.

```json
{
  "guest": { "name": "Test Diner", "email": "diner@example.org" },
  "venues": { "Fixture Cafe, Vancouver": "https://restaurant.example/book" }
}
```

Only add first-party forms whose operators have agreed to this contract. Do not point it at consumer booking sites, widgets or logins. A configured endpoint must use HTTPS on the default port and a fixed path. The provider rejects private, reserved and loopback IPv4 addresses. It pins a validated address per request, checks TLS and rejects redirects. Each quote and approval runs in its own offline Chrome profile with JavaScript disabled. The server relays only the verified page and the approved submission. It never forwards browser cookies.

## Optional native desktop connector

On a dedicated isolated host, set `HUGO_ISOLATED_DESKTOP=1` and `IGBOT_TABLE_BROWSER=agent-desktop`. See the [desktop setup and test procedure](hugo-desktop.md). The operator prepares the isolated environment first. Only an approved commit may ask the native driver to click “Book table”. A quote uses a headless browser. The browser receives placeholder guest details in both steps. An inaccessible, changed or ambiguous window stops the action, with no fallback to another driver.

## Optional Browserbase connector

Leave `IGBOT_TABLE_BROWSER` unset or set it to `local` to keep using Chrome on the bot host. For cloud sessions, set `IGBOT_TABLE_BROWSER=browserbase` together with `BROWSERBASE_API_KEY` and `BROWSERBASE_PROJECT_ID` in the bot's private server environment. Use a dedicated project. Never expose these settings to chat or client code. Disable Playwright and Node debug logging. Missing credentials, an unexpected session or a connection failure stop the operation without switching to a local browser. Switching project or browser invalidates outstanding quotes.

Obtain the diner's and venue's consent to US West processing before enabling this option. Each successful availability page can start a billable [Browserbase session](https://docs.browserbase.com/reference/api/create-a-session) for a quote or approval. Hugo requests a fresh 60-second session restricted to the venue domain, with persistence, proxies, CAPTCHA solving, [session recording and logging](https://docs.browserbase.com/platform/browser/observability/observability) disabled. It connects over secure WebSocket only and [requests release](https://docs.browserbase.com/reference/api/update-a-session) on completion or failure. Session expiry provides a backup if connectivity fails.

The remote browser sees venue HTML, slot, request ID and receipt, which a provider or authorized project member could see during the session. Require venues to omit personal information from those pages. Hugo uses placeholder contact details in remote forms and inserts the diner's real contact details only on the bot host when submitting the approved request to the venue. No accounts, saved logins or payment details are needed in Chrome. The same narrow venue contract and approval rules apply to every driver.

## Venue contract

For `Fixture Cafe, Vancouver · 4 people · 2099-01-02 at 19:00`, the server reads `GET /book?party_size=4&date=2099-01-02&time=19%3A00`. This must be a read-only availability check. It must never hold or book a table. Only return this form for an available slot. Use HTTP 200 and UTF-8 HTML under 128 KiB. Escape all interpolated values, preserve field order, and match the visible text and fee terms exactly.

```html
<h1>Fixture Cafe, Vancouver 2099-01-02 at 19:00 for 4</h1>
<p>No deposit, booking fee, cancellation fee or no-show fee. Pay at the restaurant.</p>
<form method="post" action="/book">
  <input type="hidden" name="venue" value="Fixture Cafe, Vancouver" />
  <input type="hidden" name="party_size" value="4" />
  <input type="hidden" name="date" value="2099-01-02" />
  <input type="hidden" name="time" value="19:00" />
  <label>Name <input name="name" required /></label>
  <label>Email <input type="email" name="email" required /></label>
  <label>Request ID <input name="request_id" required /></label>
  <button type="submit">Book table</button>
</form>
```

Chrome fills and validates the form in its isolated session. The signed quote lasts up to five minutes. Only the operator's private approval can authorize submission. On approval, the application claims the action once, reads the form again and verifies the current offer before clicking. The server checks the browser's exact encoded body and destination before sending the POST. A change in venue, slot, fees, guest configuration or form fields invalidates the action.

The venue must recheck availability and terms atomically when it accepts the POST. It must never substitute another slot, add a charge or require a card. The `Idempotency-Key` header and `request_id` field carry the same stable action ID. The venue must enforce uniqueness and return the same receipt for a duplicate. A successful receipt must include that ID and a unique restaurant confirmation code. For a sample ID of `action-01`, the receipt would read

```html
<h1>Confirmed Fixture Cafe, Vancouver 2099-01-02 at 19:00 for 4</h1>
<p>No deposit, booking fee, cancellation fee or no-show fee. Pay at the restaurant.</p>
<p>action-01</p>
<output>RES-1001</output>
```

If a submission may have reached the venue and the receipt is missing or mismatched, the result stays unknown. Hugo never retries it automatically. Verify with the venue before making another booking.

## Offline verification

Run `node --import tsx scripts/check-browser-tables.ts` on a host with Google Chrome. The smoke test mocks DNS and HTTPS in memory and uses real Chrome for form filling and submission. It exercises private-address and redirect rejection, quote-only reads, tampered quotes, changed terms, wrong slots, extra payment fields, a different form destination, a successful receipt and an ambiguous receipt. It cannot create a real reservation.

Run `node --import tsx --test tests/table-browser.test.ts` to verify configuration, session restrictions, URL validation, failure handling and release. The tests mock the Browserbase API and browser connection. They do not verify live cloud access or any real venue.
