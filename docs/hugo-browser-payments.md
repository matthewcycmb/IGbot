# Private checkout with Browserbase and Evervault

Hugo can submit one reviewed, fixed-price order after the customer approves its exact terms on the private payment page. The website must already have calculated all taxes, fees and any optional amounts. This adapter does not accept a card in Instagram, decide how much to spend, handle recurring charges, or resolve an issuer challenge. A payment token alone gives Hugo no authority to charge a customer.

## Setup

1. Create an isolated [Evervault sandbox application](https://docs.evervault.com/developers/sandbox) and a server key with Browser Tokens access. Use [Evervault Card Collection](https://docs.evervault.com/cards/card-collection?client=browser) on the approval page. Keep the server key out of the client build. The iframe returns encrypted card number and CVC values. Submit these once over HTTPS and discard them. Never persist the CVC or add form contents to logs, monitoring, chat, or retry queues.
2. Upload the CA from [Evervault](https://ca.evervault.com) to the dedicated Browserbase project using [Browserbase trusted CA certificates](https://docs.browserbase.com/features/proxies). Check that the project supports external HTTPS proxies. Set the resulting certificate ID in the server environment. Never disable TLS verification.
3. Configure the worker's existing web switches and Browserbase project. Set the following values only on the server. Keep the adapter disabled until a merchant has authorized automation and the sandbox contract has been tested.

```dotenv
HUGO_PAYMENT_MODE=off
HUGO_PAYMENT_RELAY=server
HUGO_PAYMENT_LIVE=0
HUGO_PAYMENT_LIMIT_CENTS=2500
HUGO_PAYMENT_MERCHANTS=[]
EVERVAULT_TEAM_ID=
EVERVAULT_APP_ID=
EVERVAULT_API_KEY=
EVERVAULT_CA_CERTIFICATE_ID=
```

Use `sandbox` mode with a dedicated sandbox merchant and Evervault sandbox credentials. A merchant policy takes the following shape. Replace the illustrative hostname with an HTTPS origin operated by the authorized merchant. Every entry must match the configured mode.

```json
[{"origin":"https://checkout.samplemarket.ca","prefix":"/payments/","merchant":"Cedar Store","currency":"CAD","mode":"sandbox"}]
```

The active policy determines the destination and currency. The spending cap uses minor currency units. A live rollout requires separate production credentials, approved production origins, `HUGO_PAYMENT_MODE=live` and `HUGO_PAYMENT_LIVE=1`. Set the mode back to `off` to stop new payments. Browser jobs already dispatched to a merchant may still complete.

## Merchant contract

The URL is the exact origin and prefix followed by one nonsecret order ID of 6–90 letters, digits, hyphens or underscores. The order must be immutable, enforce the amount, expiry, ownership and single-use order ID on the merchant server, and support an idempotency key. No signed login or private links belong in DMs.

An HTTPS GET returns a script-free single form using POST to the identical URL and standard URL-encoded fields. Use six hidden fields named `order_id`, `amount_cents`, `currency`, `description`, `expires_at` and `mode`. The ISO deadline can be at most one hour away. The only other fields are four named controls with standard autocomplete values `cc-number`, `cc-csc`, `cc-exp-month`, `cc-exp-year` and one unnamed submit button. See the [fixture and integration tests](../tests/payment-browser.test.ts).

Hugo binds the approval to the server quote, rechecks it before claiming the operation, and checks the form again immediately before dispatch. [Evervault Browser Tokens](https://docs.evervault.com/browser-tokens) restrict decryption to the exact merchant hostname and payment path for 60 seconds. Hugo reconstructs only the verified controls in an isolated Browserbase session. Browser recording, session logging, third-party scripts and redirects are disabled. The browser sends one request with the approved fields, temporary tokens and the same action UUID as the idempotency key.

The merchant must return a successful JSON receipt with matching order ID, currency, mode and amount, a paid status and a non-sensitive confirmation reference. An example follows.

```json
{"status":"paid","order_id":"Order_dog-42","currency":"CAD","mode":"sandbox","amount_cents":2400,"reference":"FOOD_test1234"}
```

A missing or conflicting receipt after submission means the payment is uncertain. Check the merchant's records before considering another attempt. This adapter verifies the immediate merchant receipt. It does not infer bank settlement, handle refunds or automatically retry a charge.

## Verification

Run `node --import tsx --test tests/payment-browser.test.ts`. These tests use an isolated local Chrome process with intercepted requests and synthetic provider responses. They exercise the actual form, token policy, browser restrictions, exact POST payload and receipt checks. They never create a cloud session or charge a card. A real Evervault sandbox app, configured Browserbase project and approved test merchant are needed for an independent provider check.

## Hugo deployment and checkout flow

In an authorized private DM, `hugo test takeout` asks how many veggie tacos to simulate. Only the chat identified by `HUGO_CHECKOUT_TEST_CHAT` can use it. One to four tacos at $6 CAD each are available. The resulting page uses public test values and has no field for entering a real card. The fixture checks both test values after Evervault replaces the tokens. It also checks a signed expiring quote, a prior server claim and the matching idempotency key. No restaurant, payment processor or calendar receives this test.

In live mode, an authorized merchant can provide a public order URL following the contract above. A message such as `Hugo pay this order https://checkout.samplemarket.ca/payments/Order_dog-42` requests a review. The private link expires in at most five minutes. It is a bearer link, so keep it private. Preview fetches never start a paid job. The customer sees an exact total and approves a single order on the payment page. The merchant must independently enforce order ownership and expiry.

The invitation binds the customer, chat, source message and quoted offer. New messages, edits, pauses, an expired link or a changed total invalidate it. The server consumes it once. The page shows the outcome and the bot queues a receipt or verification warning in the same eligible DM. A lost DM must never initiate a second purchase. A payment receipt proves payment only. It cannot be used to infer a confirmed table, a prepared meal or a calendar entry.

### Payment transport

Set `HUGO_PAYMENT_RELAY=server` for the separate server connection. Browserbase supplies an isolated standard session and receives no proxy credentials. Hugo intercepts exactly one approved browser POST, verifies every field, then sends the unchanged tokenized body via the HTTPS Evervault relay. The relay client uses normal TLS validation for the proxy and the [Evervault CA](https://ca.evervault.com) for the inner connection. The public CA in `src/server/evervault-ca.json` expires in February 2032. Check for CA rotation when updating the integration. The server verifies the receipt independently of the browser connection. The browser receives an empty acknowledgement. The server never retries through a direct connection.

Alternatively `HUGO_PAYMENT_RELAY=browserbase` uses the managed proxy configuration on a project with proxy support. A free Browserbase project may return HTTP 402 for this feature while accepting standard sessions. There is no automatic switch or retry after a payment attempt. Only the managed proxy mode needs a Browserbase CA ID. [Evervault sandbox apps](https://docs.evervault.com/developers/sandbox) use their own encryption keys. Never accept SDK debug ciphertext as a sandbox indicator.

For integration checks use a separate sandbox app, a single origin matching the deployed Hugo instance and the prefix `/practice-pay/`. The sandbox route rejects live mode and changed totals. The private link never carries payment data. Failure reports contain a reference and an incident category, without message text, URLs, card data, provider bodies or proxy credentials.

### December 29 release verification

These checks used a private Instagram conversation and the deployed Hugo service. The reservation and payment destinations were isolated fixtures. No customer card, restaurant inventory, email or calendar was involved. The browser timings below are single observations.

| Check | Observation | What it establishes |
| --- | --- | --- |
| Ask for takeout without a restaurant, then specify Nuba Kitsilano | Hugo asked for a restaurant or cuisine and area, then returned the [Kitsilano menu](https://www.nuba.ca/menu?location=kitsilano). | The live chat could resolve a supported public menu and clearly leave checkout to the customer. |
| Ask for a table without details, then supply the party, date, time and practice link | Hugo asked for the missing details, proposed the table, waited for approval and returned a matching sandbox receipt. | Instagram delivery, form intake, approval, browser submission and receipt verification worked with the practice merchant. |
| Request the private test menu, select two tacos and approve the displayed CAD 12 total | The test page showed a verified receipt in 2.64 seconds after approval. The same reference arrived in Instagram. | The configured Browserbase session and Evervault sandbox relay could complete the reviewed form. No money moved. |

Production verification for a new merchant requires its own authorization and a matching receipt from that merchant. An encrypted payment token cannot provide access to reservation inventory. For the current private pilot keep live payments off, check that the payment page explicitly says it is a simulation and use no real card data. An approval with an uncertain receipt should be investigated in the merchant system before any further attempt.
