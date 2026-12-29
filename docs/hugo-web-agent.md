# Website navigation in Hugo

In a private Instagram DM, try “Hugo, book an appointment at” followed by a public HTTPS page. To take control, send “open it in Live View” immediately after a supported reply, or “open” followed by the public link and “in Live View”. Never send a login link, password, verification code, or card details to Hugo.

## What happens to the request

1. The existing booking router prioritizes a matching authorized provider or merchant. Public link discovery runs outside the database transaction. Group members must move to private DMs for personal details and takeover.
2. Hugo reads the public page without cookies. It can follow up to three same-origin booking links. On approved sites it may use an isolated Browserbase session to render one page that needs JavaScript. This mode blocks writes and permits only a limited set of public GETs. If the site publishes a recognized external scheduler, Hugo can return its link to the user.
3. A single clear public link skips model calls. For a choice between eligible links, Stagehand v4 observes and clicks an inert copy of the menu in Browserbase. Only prefiltered UI labels and a fixed objective reach the selection models. Their output is a candidate number. Hugo validates the number and uses the corresponding real published URL. A failed selection can fall back to one Browser Use run. Ambiguous duplicate labels, unknown destinations, loops and timeouts stop navigation.
4. For a reviewed merchant, Hugo checks service, location, price, time and terms, asks for missing details and waits for approval. It repeats discovery and verifies the quote before sending any guest details. Changed routes or terms invalidate that offer. A write needs a separate claim and approved endpoint. The confirmation and optional calendar entry require a matching receipt.
5. Other sites get a direct link or an optional private browser. Hugo cannot infer that the customer completed a booking in a handoff. Check the merchant receipt before trying again.

## Operator setup

Apply [the handoff table migration](../scripts/web-agent-live.sql) in the worker schema before deploying. The worker needs SELECT, INSERT and DELETE on that table. New databases can use the complete schema. Keep keys in the server environment. Use HTTPS for APP_ORIGIN, active Meta DMs, HUGO_WEB_ENABLED=1, HUGO_WEB_AGENT=1 and HUGO_CONCIERGE=1.

| Setting | Purpose |
| --- | --- |
| BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID | Sessions for Stagehand, public rendering and Live View. Stagehand uses the Browserbase model gateway. |
| HUGO_WEB_RENDER_HOSTS | Comma-separated exact public hostnames reviewed for read-only rendering. Pages requiring third-party widgets or cookies may need a direct link. |
| HUGO_LOCAL_HAIRCUTS | Set to 1 to search the reviewed directory from private haircut requests. A business with several branches prompts for a location. |
| HUGO_LOCAL_AVAILABILITY | Set to 1 for bounded public calendar checks. Unsupported calendars fall back to the reviewed booking link. |
| HUGO_LOCAL_LIVE_VIEW | Set to 1 to accept the exact first-party entry pages in the directory. A storefront that only has a shared scheduler remains a direct link. |
| HUGO_LIVE_VIEW_HOSTS | Independently reviewed hostnames for manual takeover. No wildcards or arbitrary redirects. |
| HUGO_BROWSER_USE_ENABLED, BROWSER_USE_API_KEY and HUGO_BROWSER_USE_POLICY_ID | Set the flag to 1 and supply a Browser Use Cloud key for v4 runs and session cleanup. Configure a deny-all network policy for the hosted agent. With no policy ID the optional browser-only integration uses separate browser credentials and the local screenshot selector. |
| HUGO_CONCIERGE_VENUES | See [merchant configuration](hugo-concierge.md). For multi-page discovery set `navigate` to true, `url` to the canonical public entry point and `submitUrl` to the exact reviewed POST endpoint on the same origin. On a reviewed single-merchant origin, you can instead omit `submitUrl` and set `discoverSubmit` to true for a native guest form. Confirm support for a server-rendered schedule before enabling it. |
| HUGO_CANCEL_VENUES | Optional JSON array of objects with `venueId` and `url`. Use a distinct same-origin endpoint with the supported no-fee cancellation form. It must be configured when Hugo books. |

Browser sessions and model calls can incur separate costs. The hosted Browser Use run sets a $0.02 model and search threshold. That threshold excludes browser time. The standard browser job limits remain in effect. To disable new agent journeys, turn off HUGO_WEB_AGENT. Turn off HUGO_LOCAL_LIVE_VIEW and clear the corresponding host list to revoke unredeemed invitations and disable HUGO_BROWSER_USE_ENABLED to stop fallback runs.

### Booking from a public entry page

A business can publish its own form action on an authorized site. Hugo requires one native scheduling form and a canonical, same-origin guest booking route. Hugo rechecks the filtered result, binds the route to the quote, and repeats discovery after approval. A changed price, service, staff member, time, policy or route invalidates the quote. A pasted URL can identify an exact approved entry page. It cannot authorize a new origin. Keep cancellation on its own approved endpoint.

The directory is separate from the write configuration. A public time requires a fresh service, price, date and location match. If Hugo cannot verify the time, the customer gets the reviewed scheduler link. Live View starts on the business website. If checkout switches domains, the customer should use the direct link.

See the [local verification report](hugo-local-checkout.md) for coverage, commands and test boundaries.

### Taking over

An invitation is a single-use bearer link valid for five minutes. Anyone holding it can redeem it, so keep it in the private conversation. A preview will not start a browser. The customer taps Open browser to launch a fresh, time-limited session on the public destination. The session lasts up to two minutes. Hugo disables recording and logs for that session and stops the session when the customer ends it. The customer can open the original site directly for mobile typing, login, verification or payment. This starts on the public URL and does not transfer session cookies, cart contents or saved credentials. Cross-origin identity and payment flows require the merchant's own browser experience.

### Cancelling

For a supported upcoming booking, ask “cancel my appointment”. The receipt must be in the latest 20 messages within 24 hours in that same private DM. Hugo checks the merchant, account and original claim, then asks for “yes, cancel” within two minutes. It checks the exact form, claims the cancellation once and requires a receipt with the original reference. A missing receipt needs direct verification with the business. Existing calendar entries remain unchanged.

### Verification

Run `npm run qa` with a dedicated local TEST_DATABASE_URL ending in _test. The web-agent tests exercise provider mocks, offline Chromium, signed DM routing, private intake, duplicate suppression and takeover. `npm run test:bookings -- all` followed by `npm run verify:bookings` separately tests the configured form adapter against 100,000 synthetic outcomes. No live merchant submission belongs in automated QA. Before enabling a merchant, test its approved sandbox, terms, fields, changed quote, confirmation, recovery and cancellation separately.

### December 28 pilot results

The live Instagram check used two private messages and a Selenium demonstration form. Both replies appeared exactly once. The browser observed 5.56 seconds for the initial request and 3.49 seconds for the follow-up. The server recorded 299 ms and 67 ms of processing, respectively. No chat model call counter increased. The test used fresh Chrome sessions at a 390-pixel viewport to open both invitations, view the remote page, verify typing in one session, end both sessions and reject both replays. The database had no remaining handoff tokens and recorded no booking attempts.

Stagehand v4 chose the calendar on a controlled menu in a live Browserbase session. In a separate forced-fallback run against simulated pages, hosted Browser Use chose the availability option and Hugo reached the expected terminal form in 3.72 seconds including cleanup. No customer credentials or merchant destinations were supplied to that selection agent.

The pilot allows public rendering and manual Live View for www.selenium.dev, kosoo.ca, www.luppolobrewing.ca, www.sunbokong.com and www.bigwayhotpot.com. The four restaurant sites passed an initial public HTML read. Only the demonstration form was used for the end-to-end takeover check. No new merchant booking or cancellation endpoints are enabled. The existing private Setmore pilot remains separate.
