# Connecting a booking or purchase provider

For Vancouver restaurants, see [Requesting a table by email or phone](venue-requests.md) for private approval, reply checks and booking limits.

This Mac starts without a transaction provider. **Finish online** opens a search or merchant site. The operator completes checkout there, including Airbnb stays. For a Shopify store, set `IGBOT_SHOP_DOMAIN` to its exact hostname. A request like `buy 2 https://shop.example/products/tee?variant=12345` can open a prefilled cart. Group messages and reminder hearts never authorize spending.

For automated fulfillment, configure a provider below in the Mac’s private `.local/bot.env` or the bot deployment’s server environment. Keep this file readable only by the operator. Restart the group service after changes. Keep credentials, payment information, traveller details and booking references out of group chat.

1. Ask in an approved group. For example, “@hugothedog.co book a flight YVR to YYZ on 2027-02-12 · 1 adult”. Use a future calendar date.
2. In **Bookings and purchases**, choose **Get quote**. Check the exact request, provider, traveller or buyer, itinerary, dates, conditions and total. Verify that you have permission to book for the person involved. Dismiss any mismatch.
3. Tick the review box only when satisfied. **Approve** can make a binding reservation or payment. **Approve test** is for sandbox quotes. Expired quotes require a fresh request. Booking does not set a meetup reminder or add an event to a calendar.
4. For **Submitting**, **Pending** or **Unverified**, use **Check status**. If the result remains unclear, verify it with the merchant before starting another order. Replaying checkout could charge twice. Use the merchant’s cancellation process for a completed reservation. A chat reminder cancellation does not cancel a booking.

## Chat confirmations

Hugo sends a single success message after a live provider returns a confirmed result with a valid reference matching the approved request. A table reply can say “All booked! Table for 4 at Cedar Grill in Vancouver on May 3 at 7pm.” It omits private notes, contact details, prices and reservation codes. The dashboard keeps the reference. Checkout links, an approved quote, a submitted form and sandbox results never count as a live booking.

For an explicitly pending live order, the worker checks status after roughly 15 seconds, then waits 30, 60, 120 and 240 seconds between further checks. It performs at most five automatic status lookups. It never resubmits the order. Unknown outcomes without an earlier pending result require manual checking. A pending or uncertain notice is sent at most once and a final result replaces any queued interim notice.

Checks pause on muted, stopped or paused groups. A missing or edited request can suppress the chat receipt. If the chat is quiet, check the private dashboard. If the provider cannot verify the result, contact the merchant before trying again.

## OpenTable restaurant reservations

Use [approved OpenTable Consumer API v2 credentials](https://docs.opentable.com/) for the matching environment. Start on preproduction. Replace each example venue and ID with a partner-verified Canadian restaurant and use a test diner.

```dotenv
OPENTABLE_CLIENT_ID=
OPENTABLE_CLIENT_SECRET=
IGBOT_OPENTABLE_LIVE=0
IGBOT_OPENTABLE_RESTAURANTS='{"Example Grill, Vancouver":12345}'
IGBOT_OPENTABLE_DINER='{"first_name":"Test","last_name":"Diner","email_address":"test@example.org","phone":{"country_code":"CA","number":"6045550111","phone_type":"mobile"}}'
```

Use the exact venue and city, including any street shown in a branch suggestion. Direct OpenTable quotes require explicit acceptance of the linked OpenTable terms in private review. For venues that authorize a compatible browser form, see [browser reservations](browser-tables.md). IGbot looks for the requested quarter-hour in restaurant local time, a standard indoor table and general policies. The connector declines card requirements, deposits, fees and special requests. A CAD 0.00 quote covers the reservation only. The diners still pay for the meal. After approval the connector checks the slot and terms again before requesting a lock and booking. If the response is uncertain, confirm directly with the restaurant. Enable production only with valid partner access, the consenting diner’s real contact details and `IGBOT_OPENTABLE_LIVE=1`.

## Duffel flights

Start with a [Duffel test token](https://duffel.com/docs/api/overview/test-mode) and fictional traveller data. Replace the token placeholder privately.

```dotenv
DUFFEL_ACCESS_TOKEN=duffel_test_REPLACE_ME
IGBOT_DUFFEL_LIVE=0
IGBOT_DUFFEL_TRAVELLER='{"given_name":"Lee","family_name":"Test","born_on":"1990-02-01","title":"ms","gender":"f","email":"test@example.org","phone_number":"+16045550101"}'
```

The direct connector handles one saved adult, nonstop economy and exact airport codes. For a return trip use `YVR to YYZ on 2027-02-12 return 2027-02-20 · 1 adult`. Flight times follow each airport’s local clock. IGbot checks the lowest-priced route offer and reprices it before purchase. Extra preferences such as time or budget prevent direct Duffel checkout. Verify these manually on the linked site. Flights requiring passport submission, multiple travellers and other cabins need a different checkout.

Live purchases require a live Duffel token, `IGBOT_DUFFEL_LIVE=1`, the actual consenting adult’s details and a funded Duffel balance. The server sends personal details to Duffel only at order creation. A successful booking charges the operator’s balance. The configured adult is the passenger regardless of who asked in chat. This is a private pilot with a single traveller. Before consumer deployment, implement individual traveller consent, required notices, payment and support procedures from [Duffel’s flight booking guide](https://duffel.com/docs/guides/getting-started-with-flights). See [order creation](https://duffel.com/docs/api/v2/orders/create-order) and [ambiguous booking responses](https://duffel.com/docs/api/overview/response-handling).

## Signed merchant gateway

Use a trusted service you control with an authorized merchant integration. The service must handle buyer profiles, permissions, inventory, charges and cancellations. IGbot implements the client in [action-provider.ts](../src/server/action-provider.ts). A generic shopping URL cannot accept this protocol.

Set `IGBOT_ACTION_URL` to an HTTPS base such as `https://merchant.example/igbot` with no query, fragment or login credentials. Set `IGBOT_ACTION_SECRET` to a shared random secret of at least 32 characters. Start against an isolated sandbox that returns `test: true` on every quote and result. For supported requests, the configured OpenTable and Duffel connections take precedence over the gateway.

The client sends JSON by POST. Every request and response carries the same action `id` and `kind` from `restaurant`, `flight`, `stay` or `purchase`.

| Path | Additional request fields | Additional response fields |
| --- | --- | --- |
| `/quote` | `request` with the requested purchase or booking | `quote` with an immutable offer. No reservation or charge at this step. |
| `/commit` | The exact approved `quote` | `status`, optional `test`, and a private `reference` for a confirmed order |
| `/status` | `quoteId` when available | Same result fields, read from the merchant without initiating an order |

Example sandbox quote response, using an illustrative expiry.

```json
{
  "id": "request-123",
  "kind": "restaurant",
  "quote": {
    "id": "table-42",
    "summary": "Example Cafe, Vancouver, 3 guests, 12 Feb 2027 at 7 pm local time",
    "total": "0.00",
    "currency": "CAD",
    "terms": "No deposit. Free cancellation until noon on 12 Feb 2027.",
    "expiresAt": "2027-02-01T19:10:00Z",
    "test": true
  }
}
```

Use decimal strings for the full total, including fees, a three-letter uppercase currency and an ISO timestamp with time zone. The gateway must bind the buyer, merchant, exact item or reservation, quantity, terms, amount and expiry to the offer. Reject edits, expired offers and substitutions. Return `confirmed` only with a verified reference, `pending` for accepted work in progress, `failed` for definite failure and `unknown` for uncertain outcomes.

### Signatures and duplicate protection

The operation is the last path component without a slash. Verify `X-IGbot-Timestamp` in Unix seconds, reject stale requests and reused `X-IGbot-Nonce` values, then verify `X-IGbot-Signature` using a constant-time comparison. Use the original UTF-8 body before parsing JSON. For both directions the header contains `v1=` followed by the lowercase hex HMAC-SHA256 digest under the shared secret.

| Direction | Input to HMAC, joined with literal periods |
| --- | --- |
| Request | `operation.timestamp.nonce.rawRequestBody` |
| Response | `response.operation.timestamp.nonce.rawResponseBody` |

Sign each JSON response using the incoming timestamp and nonce. Return an HTTP success code and `Content-Type: application/json` with at most 16 KiB of response data. Missing or invalid authentication prevents confirmation.

Validate `Idempotency-Key` against `igbot-<operation>-<id>`. Deduplicate commits durably by merchant account and action ID before contacting the supplier. Return the existing outcome for matching duplicates and reject conflicting payloads. Always read current state for status checks. Run `node --import tsx --test tests/action-provider.test.ts` for synthetic tests with all network requests mocked.
