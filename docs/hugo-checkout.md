# Booking and shopping links in Hugo

In a private Instagram DM, send a service, time and the business's public booking link. You can also ask “Hugo, can you book me a massage tomorrow afternoon?” and send the link when Hugo asks. Send the link by itself. Hugo can ask for the time or party size if missing. Review the business, time, price when available, and destination before saying yes. Send “stop” before submission to drop the request.

## What can finish automatically

| Link | What Hugo can do | How Hugo checks the result |
| --- | --- | --- |
| [Cal.com public event](https://cal.com/docs/agents) | Read the event's own agent instructions and availability. Book a single eligible individual event after collecting name, email and a separate approval. | Recheck the exact offer. Require the create response and a separate lookup by booking UID to show an accepted booking with the same event, times and attendee. Cal.com handles the invite. |
| Compatible guest site | Discover the provider's service and a native booking form, read the openings in Browserbase, collect name and phone and wait for approval. No Square token or individual registry entry is needed on this path. | Recheck the declaration, terms and exact slot, then submit once. Require a matching receipt and reference. A requested private calendar entry follows verification. |
| Published guest form | Join a waitlist, sign up, reserve a table or request an appointment on a compatible public page. Hugo shows the destination and asks before sending the details. | Recheck the signed conversation, merchant declaration and original form. Match the confirmation to the unique request ID. |
| Enabled Big Way branch | Check the live queue for an immediate visit. Ask for missing details and show the text-message notice before accepting the mobile number. | Recheck the store, form, party size and terms. Match Snappy's returned store, number of guests and queue receipt. |
| [Shopify guest cart](https://shopify.dev/docs/api/storefront/latest/mutations/cartCreate) | Look up one product, create a guest cart and verify its quantity, variant and subtotal. | The buyer checks tax, shipping and the final price at checkout. A fallback permalink can replace an existing cart when opened. |
| Other sites | Use existing reviewed integrations, a direct link or [private handoff](hugo-web-agent.md) where available. | Opening a site, selecting an item or handing over a browser does not establish a completed transaction. |

Cal.com discovery accepts canonical individual event links and unambiguous links from the business page. Extra required fields, payment or verification requirements and demo events prevent automatic submission. No calendar account, Square credentials or paid Places key is necessary for this route. A saved profile is never silently forwarded to a newly discovered host.

A second message can change the offer. Hugo checks that the approval belongs to the current private thread, the question is still current and automation is enabled. A durable claim protects against replay. If a receipt is missing after dispatch, check with the business before making another attempt. Stopping a pending request does not cancel a completed booking.

## Guest site contract

See the [three runnable example forms](../src/app/guest/%5Bshop%5D/%5Bstep%5D/route.ts) and [browser tests](../tests/guest-sandbox.test.ts). The server reads a bounded HTTPS document without credentials. The page must publish one [ReserveAction](https://schema.org/ReserveAction) describing its business, locality, service, duration and exact sibling HTTPS target ending in `book` or `reserve`. The directory matters on a shared host.

The merchant also has to opt in. It can publish `<meta name="hugo-guest-booking" content="v1">` in the head or a compatible, unambiguous native POST form declaring [WebMCP attributes](https://developer.chrome.com/docs/ai/webmcp/declarative-api) including `toolname`, `tooldescription` and `toolautosubmit`. Hugo parses the declaration as data. It does not execute tool descriptions or remote scripts. Outside Vancouver the declaration must specify `hugo-guest-timezone` and `hugo-guest-currency`. This version supports American time zones and CAD or USD.

A server-rendered guest checkout needs a supported slot control, name and telephone fields, clear pay-later terms and no fee or deposit. Hugo keeps real contact data out of the isolated browser, validates the outbound form and posts to the checked endpoint. Unsupported layouts, conflicting details and unverified destinations fall back to the merchant. Check the independently configured provider flows before enabling their own write permissions.

## Published forms

The business can publish a single server-rendered HTML form with its name in one `h1`. The form must post back to the exact public HTTPS page. Hugo recognizes these [WebMCP declarations](https://developer.chrome.com/docs/ai/webmcp/declarative-api) with the boolean `toolautosubmit` attribute and the [supported inputs](../tests/published-forms.db.ts).

| Tool name | Tool description | Visible button |
| --- | --- | --- |
| `join_waitlist` | Join the waitlist | Join waitlist |
| `sign_up` | Sign up | Sign up |
| `reserve_table` | Reserve a table | Reserve |
| `book_appointment` | Book an appointment | Book appointment |

The form must require an email address or a phone number. The customer supplies their own details and approves a separate review in the same DM. Hugo sends only required fields. A table needs party size, date and time. An appointment needs date and time. Dates and times on the review are local to the venue. An optional `hugo-guest-timezone` meta tag specifies the IANA time zone for a timed receipt. Without it, check the displayed calendar date carefully, especially across time zones. These forms provide no slot or duration data, so Hugo does not promise availability or create a calendar event.

The merchant should deduplicate by the `Idempotency-Key` header and return `<output>Confirmed REQUEST_ID</output>` using that key as the request ID. Unclear results after dispatch remain unconfirmed and Hugo does not automatically retry. Check with the business before trying again. Set `HUGO_PUBLISHED_FORMS=0` to stop this route, including pending requests. Payment, authentication, additional terms, hidden inputs, unsupported constraints and ambiguous pages require a handoff.

## Operator controls and tests

Private Meta DMs require the bot deployment and `HUGO_WEB_ENABLED=1`, `HUGO_WEB_AGENT=1` and `HUGO_CONCIERGE=1`. Set `HUGO_LINK_CHECKOUT=0` to stop pending and new link checkouts. Browserbase credentials are required for browser slots. Keep production secrets server-side. Cal.com and storefront reads share provider cooldowns across workers. These reads do not launch cloud browsers. Browser jobs are budgeted per actor, chat and deployment.

- Run `npm run qa` for automated tests, including browser fixtures, signed message handling, delivery retries and database checks.
- Run `npm run test:local-haircuts -- --conversations --linked` and open the single-use loopback link in Chrome. Start the 100 checks. Each new turn waits until Chrome acknowledges the last displayed reply. The runner checks real Hugo logic with isolated Chromium, synthetic businesses, fake contacts and simulated calendars. Results are under `.local/launch/linked`. Omit `--linked` for the separate registered merchant suite.
- For a supervised practice DM, set `HUGO_CHECKOUT_TEST_CHAT` to one internal private Meta thread identifier. Cedar, Birch and Fern under `/guest/{shop}/services` accept fictional details only. The public fixtures are stateless. Test receipts have the HX prefix and do not create appointments.
- For the optional external [Zinc sandbox](https://api.zinc.com/sandbox/quickstart), add a test-only `HUGO_ZINC_SANDBOX_KEY` to that deployment. An approved tester can send `hugo test checkout https://zinc.com/shop/products/test-success` and review the prompt. The adapter restricts items to four fixtures, sets a USD 25 ceiling and uses a fixed test address. If the result is pending, send `hugo check test order`. Hugo matches the latest sandbox claim for the same sender and private chat in the past 24 hours and uses only GET requests. An absent or ambiguous match stays unverified. The adapter rejects production keys. Test keys expire after seven inactive days. Remove the two test settings to disable the pilot.

Live customer purchases, paid deposits, automatic acceptance of third-party terms and unrestricted form submission are outside these routes. A site that changes its terms or asks for payment or account verification can require the user's own action.

[Read the 100 Chrome conversations and outcomes](hugo-linked-checkout-results.md).

## Customer-paid pickup in private Instagram messages

Hugo can open public menus including Five Guys. The customer selects their items and pays the restaurant. A menu visit, a screenshot, a redirect and a chat message saying “paid” never count as merchant confirmation.

For a participating restaurant, use its own [Stripe Payment Link](https://docs.stripe.com/payment-links/url-parameters) for each fixed pickup bundle. Have the restaurant verify the link ID, total including tax, branch, currency, quantity, availability and pickup terms. Use a one-time purchase with no adjustable quantities, upsells, currency conversion, special instructions, tips or variable charges. Deactivate links at the merchant when an item is unavailable. Removing an offer in Hugo stops new links but cannot revoke links customers already have. Stripe links can be paid more than once. Customers should use a link once and check with the restaurant if payment is uncertain. Only enable a restaurant that can fulfill paid orders.

Set the server-only `HUGO_HOSTED_PICKUP` JSON array in the bot deployment, alongside the existing link checkout flags. The following is an illustrative record with deliberately invalid placeholders.

```json
[{
  "id": "example-kitchen",
  "name": "Example Kitchen",
  "timeZone": "America/Vancouver",
  "stripeSecret": "<this restaurant's Stripe webhook signing secret>",
  "receiptSecret": "<separate random secret shared only with the restaurant>",
  "offers": [{
    "quantity": 2, "item": "cheeseburgers", "currency": "CAD", "totalCents": 2450,
    "estimateMinutes": 20,
    "url": "https://buy.stripe.com/<merchant link>",
    "paymentLinkId": "plink_<matching link ID>"
  }]
}]
```

* The DM “order me 2 cheeseburgers from Example Kitchen” matches one exact bundle. The customer reviews and pays through Stripe. Apple Pay appears only when checkout, merchant, device and wallet support it. Hugo never collects card data. This route needs no Hugo charge key or Evervault production card access.
* Configure Stripe to POST live `checkout.session.completed` and `checkout.session.async_payment_succeeded` events to `https://hugo-instagram.vercel.app/api/hugo-orders/example-kitchen`. Use a dedicated endpoint signing secret for each restaurant. Hugo checks the signed raw body, time, mode, currency, amount, link ID and random reference. Delayed payments must settle before Hugo can report payment. The encrypted chat reference expires in two hours. Keep the merchant’s own receipts enabled.
* To confirm pickup independently, the restaurant sends a second POST to the same endpoint with JSON fields `type` equal to `order.accepted`, `client_reference_id`, `session_id`, `payment_link` and `ready_at` (ISO 8601 timestamp with offset). These identifiers must match the Stripe session. Use a unique random 32-byte base64url secret and the header `Hugo-Receipt-Signature: t=<unix seconds>,v1=<lowercase hex HMAC-SHA256>` over the timestamp, a period and the exact UTF-8 body. Use a fresh timestamp on retries. Both signatures have a five-minute tolerance. Either callback can arrive first. Without this integration omit `receiptSecret` and Hugo reports payment only.
* The webhook never charges, submits or retries a purchase. It acknowledges ignored events with HTTP 204. HTTP 400 indicates a rejected request and HTTP 503 indicates a temporary storage or delivery problem. Use the restaurant's order system for cancellations, fulfillment issues and refunds.

## From a product request to a filled cart

In a private DM, try “order me two raspberry dandy from East Van Jam” or “buy 2 of https://eastvanjam.com/products/raspberry-dandy”. The merchant name list in `merchant-cart.ts` resolves search destinations. A clean product URL works without a listed alias. The current product title must match the requested name after basic punctuation and case normalization. An old URL slug alone cannot qualify a renamed product.

Hugo checks a physical item with one unambiguous variant and a quantity of 1–20, further limited by the merchant. If the merchant advertises Shopify cart capability with a Shopify tenant, Hugo uses a fixed anonymous [Storefront cart operation](https://shopify.dev/docs/storefronts/headless/building-with-the-storefront-api/cart/migrate-to-cart-api). Before creating a cart, Hugo reads the storefront’s primary domain and product from Shopify and checks the variant, stock and original shop again. The cart request sends the product variant and count. The response must contain exactly that line with matching quantity and handle, no warnings, a CAD or USD subtotal, and a checkout URL on the original shop. The encrypted checkout URL is released once through a private handoff. The buyer opens it within 30 minutes. A preview cannot consume it. Opt-out, a removed source message, a handoff to support or expired access prevents redemption.

Hugo never infers payment or a receipt from a cart. A customer may still need to select fulfillment or sign in. Set `HUGO_GUEST_CARTS=0` to disable the guest cart and redemption routes. Existing storefront permalinks remain available where supported. Five Guys currently requires a customer-operated checkout under its [terms of use](https://www.fiveguys.ca/terms-of-use-website/).
