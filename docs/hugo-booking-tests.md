# Hugo browser booking verification

**Result for the December 28 private pilot**

All 100,000 synthetic checkout cases matched their expected outcomes in offline Chrome. The separate audit rebuilt the input and checked every saved row. This measures the configured booking form adapter. It cannot estimate the probability of completing an arbitrary live request.

## What ran

[Case generator](../scripts/booking-cases.ts) · [Browser runner](../scripts/verify-bookings.ts) · [Result audit](../scripts/check-booking-report.ts) · [Recorded run](hugo-booking-results.json) · [Provider priorities](hugo-booking-access.md)

Ten thousand distinct messages each have a time-specific quote. They cover 25 service types, eight time zones and dates, ten form layouts and five request variations. Every quote branches into ten distinct checkout conditions. A shared opening turn is evaluated once per quote. Each branch rechecks a fresh document using the production browser form inspector. Duplicate checks use the actual request, venue, pages, contact and receipt, excluding the test ID and expected outcome.

| What changed after the quote               |  Cases | Correct result            |
| ------------------------------------------ | -----: | ------------------------- |
| No change                                  | 10,000 | Confirm the selected slot |
| Display order changed                      | 10,000 | Keep the selected slot    |
| A different slot sold out                  | 10,000 | Keep the selected slot    |
| An earlier slot opened                     | 10,000 | Keep the selected slot    |
| Another slot changed price                 | 10,000 | Keep the accepted price   |
| The chosen slot was withdrawn              | 10,000 | Stop before submitting    |
| The chosen price rose by one cent          | 10,000 | Stop before submitting    |
| New fees, fields or commitments appeared   | 10,000 | Stop before submitting    |
| The receipt contradicted the request       | 10,000 | Withhold confirmation     |
| The receipt was missing proof or ambiguous | 10,000 | Withhold confirmation     |

The matrix produces **70,000 local form submissions**. An offline handler captures each browser submit event with placeholder contact fields. The runner checks the endpoint, field names, values, encoding and count. It substitutes fictional contact details in memory, checks and hashes the resulting request body, then verifies a simulated merchant receipt. No merchant receives data. Every submitted case must produce exactly one form event. Every stopped case must have no submitted payload. A result marked uncertain needs reconciliation before another attempt.

The production functions handle routing, party size, date parsing, form inspection, slot and price matching, construction of the rehearsal body, and receipt verification. The runner batches documents in offline Chrome pages and uses DOM interactions in place of the production network, provider login and separate cloud session per job. The test does not run 100,000 AI conversations, signed webhook deliveries, real purchases, calendar writes or independent browser sessions. Fixtures are constructed examples based on the supported form contract. The sample businesses, prices, contacts and receipts are fictional. They do not establish merchant coverage.

Separate [browser integration tests](../tests/concierge-browser.test.ts) exercise Playwright locators, the approval boundary and mocked HTTP requests. [Setmore tests](../tests/setmore-guest.test.ts) cover its separate guest flow. [Booking routes](../tests/booking-routes.test.ts) exercise private chat, phone, group, movie tickets, food orders, travel, shopping, sensitive bookings and changed intent. A handoff is never counted as a ticket, meal or travel purchase. The older planner replay is independent of these tests.

## Separate checks

- The [Setmore guest fixture](../tests/setmore-guest.test.ts) exposed a race when the site navigated immediately after the booking response. In a local diagnostic loop the old reader lost the reference in 32 of 32 attempts. After the fix, all 16 repeats returned the matching receipt. A regression test now delays the response reader by 100 ms to force this ordering. This is a stress reproduction with synthetic data. It does not measure live failure rates.
- The [public navigation suite](../scripts/verify-web-visits.ts) passed 1,000 serverless parser fixtures and 20 Chrome smoke fixtures. It uses stubbed inference for ambiguous pages. The [computer checks](../scripts/check-computer.ts) also passed.
- An extra offline spot check exercised 16 tasks in both Chrome and the serverless parser. It included pickup and delivery menus, showtimes, conflicting admission prices, transit and tourist attractions. All 32 checks reached the intended fixture page and withheld unsupported claims. No inventory was reserved and no transaction took place.

## Private Instagram check after deployment

Four messages produced four unique replies in one conversation. The checks covered a delivery request, a restaurant contact lookup, a follow-up asking for its address and a movie ticket request. Approximate elapsed times from the browser's post-send observation to visible reply were 3.22, 3.06, 2.02 and 2.44 seconds. No model call counters increased. The database recorded no booking submissions, calls or pending actions for the check. Both purchases remained with the user. This small sample measures routing and delivery only.

## Reproduce and inspect

Run with Node 22.15 or later and Chrome or Playwright Chromium installed. No provider keys are required.

```sh
npm run test:booking-routes
npm run test:bookings -- smoke
npm run test:bookings
npm run verify:bookings
```

The full run writes `.local/booking-qa/report.json` and `.local/booking-qa/results.tsv.gz`. The second command below replays four cases without overwriting that evidence.

```sh
gzip -dc .local/booking-qa/results.tsv.gz | head
npm run test:bookings -- 0,5,6,8
```

The tab-separated columns are case number, input digest, expected decision, observed decision, last stage, error, quote digest and submitted body digest. Rows are ordered by case number. A changed input version, duplicate case, changed quote, missing row, unexpected result or incorrect submitted body fails verification. The detailed log stays local. Compare its decompressed SHA-256 with the committed report. An activity count is useful only together with these checks.
