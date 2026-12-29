# Hugo’s browser

See the [browser comparison, performance checks and confirmation tests](hugo-browser-comparison.md) for the latest release.

Hugo can open a site and follow public links for a group. Ask by name, tag the account or reply to Hugo. In a DM, just ask. No one needs to connect their personal browser.

### Questions about what Hugo can do

“U can do stuff on my behalf right?” asks for an explanation. It gives Hugo no task to execute. The [capability response](../src/server/hugo-capabilities.ts) checks whether web access is configured. In a DM it can mention a Big Way waitlist when a supported branch and browser are configured. The question alone opens no website, creates no task and calls no model. Concrete requests still go through their own handlers. A configured branch can be closed, full or unavailable.

The cloud service reads supported public pages with a limited HTML navigator. Its separate Snappy workflow uses isolated Chromium for an enabled waitlist. Ordinary private restaurant requests get booking links. Shared Google connectors and venue email requests are restricted to approved groups and private operator review. See [Google actions](tool-connectors.md) and [venue requests](venue-requests.md).

### Options for broader web actions

| Need | Integration to evaluate | Fit for Hugo |
|---|---|---|
| Personal calendar, email or task access | [Composio connected accounts](https://docs.composio.dev/docs/authentication) | Associate a private sign-in link with one verified requester. Resolve the connected account for each task so public DMs never inherit the operator's tools. |
| Interactive web forms | [Browserbase](https://docs.browserbase.com/platform/identity/authentication) and [Stagehand](https://docs.stagehand.dev/v4/basics/observe) | Reuse the existing browser integration pattern. Discover controls, validate each proposed action and hand sign-in back to the user when needed. |
| Hosted agents for less predictable websites | [Browser Use Cloud](https://docs.browser-use.com/cloud/agent/quickstart) | Compare the run API and follow-up sessions on read-only tasks. Its model budget excludes browser time and proxy traffic. |
| Applications that need a full desktop | [E2B Desktop](https://docs.e2b.dev/use-cases/computer-use) | An isolated Linux desktop can run graphical apps. A separate agent must choose each action and verify the outcome. |

**Suggested first pilot.** Pick one authorized appointment site. Open a fresh session for one requester and inspect availability. Ask for only the missing fields in a single DM. Recheck the slot, chat cancellation state, site and terms before submission. Save the attempt before dispatch and require a matching receipt before announcing success. If the outcome is uncertain, check status before another attempt. A request for help never authorizes extra purchases or optional subscriptions.

Run browser work in a separate queue with per-user budgets and expiration. Keep the dedicated Snappy driver independent. The current [driver selection](../src/server/table-browser.ts) disables serverless Snappy when `IGBOT_TABLE_BROWSER` is also set. Check [Browserbase quotas and pricing](https://docs.browserbase.com/account/billing/plans) separately from model limits. These options describe future work.

| Message | What happens |
| --- | --- |
| Hugo, open nuba.ca and find the Kitsilano menu | Hugo looks for the location’s [menu](https://www.nuba.ca/menu?location=kitsilano), opens it and sends the link. |
| Hugo, use the computer to open bigwayhotpot.com and find the Canadian locations | Hugo looks for the [Canadian directory](https://www.bigwayhotpot.com/canada-locations). This request leaves the waitlist untouched. |
| Hugo, open www.museumofvancouver.ca and find admission prices | If the site is new, the operator sees the domain, group and goal under private requests. A checked approval allows a single visit and shares the resulting link with the group. |
| Hugo, use the computer to book a table for four at Nuba in Kitsilano on Friday at 7pm | The reservation workflow checks the venue, time, party size and availability of a booking connection. Unconnected venues get a handoff link. |
| Hugo, add a task to bring ice | Hugo changes this chat’s own checklist. Shared Google actions have their own approval process. |

### What runs

The [request parser](../src/server/computer-request.ts) uses the latest addressed message. A supported domain resolves to an operator-selected public home page. A group request for a new host creates an encrypted review card. Hugo checks the original message, participant, group, expiry and approval again before accessing it. An approval cannot persist the domain, sign into an account, start a desktop session or approve a separate action. General browsing in DMs uses supported sites. Explicit booking links use the separate read-only checks below.

The site receives ordinary HTTPS requests from the worker’s public IP. The worker resolves DNS and checks public IPv4 addresses, then pins the connection to a checked address with normal TLS certificate validation. The browser gets no credentials, personal profile, cookies, scripts or network access. It parses HTML outside the active document. A single exact label needs no model call. Otherwise the selector can receive the short goal, hostname and a screenshot of up to 20 filtered navigation choices. Duplicate exact labels require clarification. The screenshot covers only the disposable navigation panel. Keep private information out of requests.

[Simular Agent S3](agent-s.md) selects one numbered control at a time or abstains. Hugo checks the proposed link and enforces a maximum of two same-origin navigation steps. The default Playwright driver creates a fresh headless Chrome context for each job. Public requests to known sites can reuse the offline process for up to 64 jobs or 45 idle seconds. On an isolated worker, an explicit computer request can use [Vercel agent-desktop](hugo-desktop.md) to click a button after checking the window and accessibility reference. The worker verifies that the exact expected address loaded. No alternate driver retries an uncertain click.

The result is a verified destination. A matching hours or admission line may be included for a supported site. Unknown sites return only a link with Hugo’s own wording. A successful page load cannot confirm a booking. Script-only pages, redirects, login prompts, bot challenges, cross-site links and most query strings are unsupported. Hugo accepts Nuba’s published branch selector on its exact menu path.

### Limits and actions

Hugo can skip the selection model for a unique public link such as “View our dinner menu” when someone asks for the dinner menu. Different links that both match the same page name require clarification.

Hugo allows five browser jobs per person across chats and ten per conversation in a rolling hour. The operator sets the shared hourly allowance through `HUGO_WEB_HOURLY_LIMIT` (default 20). Each venue in a multi-venue search uses a job. When a browser request hits a cap, Hugo estimates the next available slot from the latest applicable expiry, rounded up to a minute. The ledger stores keyed digests and timestamps. Failed visits and requests awaiting approval count toward those budgets. The worker also applies its existing group, direct-message, stop, edit and throttling checks.

[Browser bookings](browser-tables.md) require a configured, consenting venue, private diner information, a current offer and specific approval. On the native adapter a verified click releases one inspected request to the merchant. Matching confirmation is required before Hugo reports a booking. Group hearts only confirm reminders. Gmail drafts, Calendar and Tasks use their scoped connectors. A public page has no authority over any of these actions.

### Private forms

Hugo submits a clear request as soon as the connected site’s required fields are complete. There is no separate confirmation command. In a group, ask “Hugo, join Sample Cafe waitlist for two.” If the venue needs only a party size, Hugo can finish in the group. If a detail is missing, the requester can answer the next question directly or swipe to reply. Other members cannot fill that person’s request.

For contact details or a personal service, Hugo directs the requester to DMs. Send the request in private. Hugo asks for **all missing required details in one message**. Reply with the details separated by commas or line breaks, in any order. If the site needs both a name and a service, label those two so Hugo can tell them apart. A partial answer keeps the valid details and leaves only the missing ones to answer.

| In the DM | What Hugo does |
| --- | --- |
| “Join Sample Cafe waitlist for two” | Checks the connected form and carries forward the party size if required. |
| The form also requires email and phone | “For Sample Cafe’s waitlist, can you send your email and phone number? I’ll send the request to cafe.example once I have all the details.” |
| “guest@example.org, 604-555-0123” | Checks both values and submits once if the request is complete. |
| “guest@example.org” alone | Keeps the email and asks for the phone number. |
| “Change email” | Asks for the replacement while the request is still open. |
| “Book a haircut appointment tomorrow at 3pm” | Asks for the appointment link when needed. A supported form can use the service and time from the first message. |
| “Service: haircut, tomorrow at 3pm, name: Casey Vale” | Fills all four details in a pending appointment request. Dates and times use the venue’s time zone. |
| “Cancel” | Drops the current draft. An existing reservation needs cancellation through the venue. |

The last required answer triggers the submission. A complete initial request can go through immediately. Hugo checks the original messages and the form again, then sends a receipt only after the provider confirms. A request for a link or status does not initiate signup. If a result is uncertain, check with the provider before trying again. This intake covers connected waitlists, signups, reservations and appointments. Ordinary browsing and separate booking adapters keep their own limits and approvals.

**Public links.** With `HUGO_WEB_ENABLED=1` and `IGBOT_DIRECT_MESSAGES=1`, a DM asking to book can include a single public HTTPS link. Hugo checks visible required fields. A compatible [published guest form](hugo-checkout.md#published-forms) can proceed to a separate review and approval in an active private Meta DM. Other static pages open for the user to finish. A link alone cannot authorize a submission. Login links, payment, unknown terms, unsupported scripts, ambiguous forms, redirects and most query strings require a handoff. No one should send passwords, payment details or one-time codes to Hugo.

**Big Way.** Set `HUGO_BIG_WAY_STORES` to a comma-separated list of enabled store IDs from the [branch directory](../src/server/big-way.ts) only for approved locations. Leave it empty for link-only service. The [Coquitlam waitlist](https://gosnappy.io/lineup/?force=true&storeId=5065) has ID `5065`. Its official page supplies the current party count when available. Hugo supports groups of 1–8 or 1–10 according to the reviewed branch form, with a +1 mobile. It checks the branch name, street address, party choices, required fields, [terms](https://gosnappy.io/terms-of-service.html), [privacy policy](https://gosnappy.io/privacy-policy.html) and text consent. A request to book for a future date gets a handoff. Hugo never assumes the preselected party size.

For an enabled branch, “Hugo, book Big Way” followed by “Coquitlam Centre” gets one short question. In a group, Hugo asks “Coquitlam Centre, gotcha. Can you DM me ‘join Big Way Coquitlam waitlist’?” In a private chat, after checking the live form, Hugo asks “Coquitlam Centre, gotcha. What’s your name, mobile number and party size?” If the original request already included the party size, the question skips it. An informational lookup, a future reservation or a disconnected branch gets a short self-service link instead.

For a direct request like “join Big Way waitlist”, the Vercel worker can check the sole enabled branch while the person chooses a location. This read uses the normal browser allowance. Only a matching branch in the same DM can reuse that check within 45 seconds on the same server. A new server or an expired preview needs a separate live read. Hugo always verifies the form again before filling it.

The same DM explains that sending your own number accepts Snappy’s terms and privacy policy plus Big Way’s waitlist updates and promotional texts. Reply “terms” for the official links, message frequency, rates and opt-out details. That reply keeps the draft open. You can answer “party of 3, Casey Vale, +16045550123” in one message. If you send your number first, Hugo asks only for the remaining details. Before signup, Hugo verifies the exact notice and the reply that supplied the number. A number sent before the notice cannot be reused. In a private Meta DM, if the number differs from your saved booking number, Hugo shows the last four digits of the new number and waits for “yes” or “change number”.

Hugo submits once per approved set of details. If Snappy rejects the mobile number or returns an unspecified 400 or 422, Hugo can keep the name and party size for the rest of the ten-minute draft. Reply with a different number once, “link” for the official form, or “cancel” to clear the draft. A correction requires a fresh notice and live history check. An immediate correction may wait up to about one second for local Meta read capacity. Hugo never automatically repeats the submission. Duplicate entries, rate limits, verification challenges and uncertain outcomes do not trigger a phone correction.

Snappy's verification iframe loads Google's `/recaptcha/api2/webworker.js`. The iframe alone does not show that the verification step can complete. Hugo allows that specific script and leaves any interactive challenge to the customer. For the displayed +1 calling code, the proposed phone value must equal either the ten approved digits or those same digits with a literal +1 prefix. The live queue count can change between review and submission.

**Finishing verification on a phone.** An explicit verification rejection or a verification failure before dispatch can trigger a five-minute invitation in an active private Meta DM on HTTPS. A preview cannot redeem the invitation. The server checks the enabled branch, original messages, current channel and delivery. Edits, newer messages, STOP and account restrictions invalidate the invitation. An unknown result, duplicate or access denial never generates a prefill link.

**Browserbase Live View.** When Browserbase is configured and the reviewed fingerprint is available, Hugo offers `/waitlist/live`. The guest chooses whether to open a new, isolated browser. A verified Hugo setup session for the same Instagram sender and private chat can skip the last-four check. Otherwise the first four-digit attempt consumes the invitation, including a mismatch. A guest who opts to remember this browser after a successful check can skip the digits for the same phone, actor, thread and channel for up to 30 days. Only the latest remembered browser can use this shortcut. Clearing site data forgets it locally. STOP and Forget revoke it on the server. The private link is still required each time.

Hugo rechecks the original form and fills the guest’s name, phone and party size. The session lasts up to two minutes including startup. Recording, logging and automatic challenge solving are disabled. The guest handles verification and taps Join. Only one matching request can pass, after an additional approval check. A verified active receipt can trigger the usual private photo and opted-in email. Closing the page, clicking Join or reaching a success URL alone never confirms an entry. Check your texts before trying again if the outcome is unclear.

Set `HUGO_SNAPPY_LIVE=0` to disable new Live View invitations and use the native `/waitlist` handoff instead. That option is also available before launch or if the session cannot be prepared. The guest can choose a blank form or enter the last four digits to open Snappy with their name and national telephone number in the URL. Only direct prefill adds contact details to the merchant URL in the guest’s browser, where they can appear in site logs and history. Keep both links private. Snappy starts at four on that page, so the guest must review the size, tap Join and handle verification. Hugo cannot observe the separate browser’s receipt.

When diagnosing a waitlist failure, `request_mismatch` with `sent: false` means Hugo blocked the proposed request. After dispatch, the log records the stage, HTTP status if available, outcome, elapsed time and recognized Snappy error code format. Keep names, phone numbers, receipt IDs, URLs and raw response text out of incident reports. HTTP 400 alone does not identify a bad mobile number.

If a successful response contains both receipt identifiers but lacks the party size or status, Hugo can read that receipt once from the same store. Confirmation requires a matching party, active status, matching identifiers and no conflicting store. A timeout, server failure or conflicting receipt stays unconfirmed. Check with the restaurant before attempting another entry. The offline Chrome and signed DM tests use synthetic contact details and merchant responses.

- On a local worker Hugo uses a disposable, sandboxed Chrome session.
- On a supported Linux x64 Vercel deployment, set `HUGO_SNAPPY_BROWSER=serverless` and leave `IGBOT_TABLE_BROWSER` unset for the dedicated Snappy browser.
- For Browserbase, set `IGBOT_TABLE_BROWSER=browserbase`, `BROWSERBASE_PROJECT_ID` and `BROWSERBASE_API_KEY`. This browser can incur provider charges. It processes the name and phone in the US during submission. Hugo identifies the browser provider in the mobile question and requests a short-lived session with recording, logging, proxies and challenge solving disabled. A changed project invalidates the draft.

**Other connected sites.** Set the private worker variable `HUGO_REQUEST_FORMS` to a JSON array of operator-approved integrations. This sample shows the format only.

```json
[{"label":"Sample Cafe","url":"https://cafe.example/waitlist","button":"Join waitlist","timeZone":"America/Vancouver"}]
```

Each entry binds one label, exact public HTTPS endpoint and submit button. Set the venue’s IANA time zone for appointments and reservations. It defaults to Vancouver. The supported buttons are `Join waitlist`, `Sign up`, `Book appointment` and `Reserve`. Use the [form contract tests](../tests/request-form.test.ts) as working HTML examples.

The site must offer a single, fee-free, server-rendered POST form with ordinary labels, no scripts, hidden inputs or additional consents, and the same URL for reading and submission. Supported controls include name, email, phone and party size. Appointments and reservations require both date and time and may also require a service. Only required fields enter the request. The server must deduplicate on the `Idempotency-Key` header and return an HTML receipt containing only `<output>Confirmed REQUEST_ID</output>` with the matching ID. An unsupported site gets a handoff.

**Privacy and tests.** Hugo uses a separate encrypted draft with a ten-minute lifetime. The worker drops it on cancellation or completion and removes expired drafts during maintenance. Contact answers stay out of model inputs, quotes, group replies and the dashboard. Sent DMs remain visible to the account owner, Instagram and its messaging provider. Type field answers in the private chat. No model call is needed for this intake.

Run `npm run qa` for the recurring checks, including private DM events, browser fixtures and database tests. For a focused local check run `node --import tsx --test tests/form-fields.test.ts tests/form-orders.test.ts`. [The field order test](../tests/form-orders.test.ts) exercises 20,354 supported form sequences. It checks that 20,352 ask exactly one question and accept one combined reply, that the two empty forms need no question, and that receipts omit contact details. [The reply tests](../tests/form-fields.test.ts) cover partial answers, invalid details, corrections, local time and Snappy’s notice. The Big Way browser fixture uses local Chrome with simulated responses. No test joins a real queue.

### Operator setup

The Mac pilot enables public browsing by default. The worker needs Chrome, Python 3 and Hugo’s model credential. Run `npm run bot:setup` to apply the dedicated schema before updating the staged worker. Use `npm run bot:open` for the private dashboard. Under **Connected services & usage** check navigation, native click policy and booking setup.

| Private worker setting | Purpose |
| --- | --- |
| `HUGO_WEB_ENABLED=0` | Disable public browsing and web approvals. |
| `HUGO_PUBLIC_SITES` | Comma-separated canonical public hostnames to permit without per-request review. Include the actual www prefix where required. |
| `HUGO_ISOLATED_DESKTOP=1` | Operator declaration that this worker has its own disposable desktop with Accessibility enabled. Keep off on personal devices. The flag does not provision isolation. |
| `IGBOT_TABLE_BROWSER=agent-desktop` | Use native clicks for the separately configured and approved booking form on an isolated desktop. |

The code uses [Vercel’s CLI](https://github.com/vercel-labs/agent-desktop) at version 1.4.1 and an [adapted Agent S3 prediction path](https://github.com/simular-ai/Agent-S/tree/2398522ca3d4f321da241a9f67781d63587283b1/gui_agents/s3). It excludes general shell, clipboard, keyboard and unrestricted desktop commands. The operator’s personal Instagram session stays separate from the worker.

### Verification on December 27, 2026

| Check | Observed result |
| --- | --- |
| `node --import tsx scripts/simulate-computer.ts` | 512,000 synthetic request combinations passed. 128,000 routed to known sites, 64,000 required review, 192,000 were blocked and 128,000 stayed quiet. These are deterministic routing checks. |
| TypeScript, unit and isolated PostgreSQL tests | 581 passed, including single-use approval, concurrent review, cancellation, source changes, budgets and one-time group welcome. |
| Staged production build and dedicated Chrome tests | Build passed. All 43 phone and desktop checks passed, including 11 dedicated dashboard tests covering the welcome preview and one-off review. The separate 100,000-conversation replay also passed. |
| `python3 -I -S -B scripts/agent-s/test_select_control.py` | Six checks passed for the restricted Python interface. |
| `npm run test:computer` with `-- --native` on the isolated test process | Passed with fixture pages and simulated model choices in headless and native modes. An early run could not verify a desktop action. Three traced two-step runs and a complete rerun passed. A later trace reproduced a transient hidden window before dispatch. See the [latest checks](hugo-browser-comparison.md). |
| Native booking fixture | A real Chrome button click produced one simulated merchant submission. Changed terms and altered forms were blocked. A mismatched receipt stayed unconfirmed. No live reservation or purchase took place. |
| Live public sites | Real Agent S model calls reached Big Way’s Canadian directory with a native click and Nuba’s Kitsilano menu with headless Chrome. |
| Approved Instagram group | One request, one reply with the exact branch menu link in 13.226 seconds. The one GPT-6.3 Astra selection used 1,439 input and 9 output tokens. The ledger estimated US$0.001354, excluding provider fees. |
| Invitation behavior | New-group behavior was verified with synthetic group events. Existing groups and DMs received no retroactive intro. |

Synthetic checks exercise software behavior. They do not retrain the model or guarantee that an external site will continue to work.
