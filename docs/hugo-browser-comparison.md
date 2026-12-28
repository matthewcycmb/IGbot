# Choosing a browser for Hugo

Reviewed December 27, 2026. Costs are in US dollars. The pilot has one approved group, private DMs and an existing Mac. The important measure is time and cost per correct, verified outcome. A page load, a submitted form and a confirmed table are three different results.

## Recommendation

Keep local Chrome with Playwright. Handle exact matches and structured booking controls in code. Use the restricted [Simular Agent S3 selector](agent-s.md) when a public page needs interpretation. Reserve [Vercel agent-desktop](hugo-desktop.md) for an explicitly isolated machine that needs OS-level accessibility clicks. Browser Use Cloud is the first alternative worth measuring if the Mac runs out of capacity or availability becomes a problem.

Browser engines render pages. Agents decide what to do. A restaurant or booking provider holds the inventory and issues the receipt. Changing engines alone cannot grant permission, create an inventory connection or establish that a reservation succeeded. The pilot uses no vendor-specific stealth capability. A challenge, login wall or ambiguous receipt stops automation.

## What the shortlist actually changes

| Option | What Hugo would get | Cost and operational fit | Decision |
| --- | --- | --- | --- |
| Current Chrome, Playwright, Agent S and agent-desktop | Playwright handles the browser, the [Agent S](https://github.com/simular-ai/Agent-S) subset proposes a numbered control and [agent-desktop](https://github.com/vercel-labs/agent-desktop) handles opt-in native clicks. | No additional hosted browser fee. Existing hardware, networking, Instagram and model charges still apply. Playwright [separates storage by context](https://playwright.dev/docs/browser-contexts). | Keep. The action and receipt checks already run here. |
| [Browser Use](https://github.com/browser-use/browser-use) | Two choices. Its open-source agent can plan browser work. Its [hosted Chrome](https://docs.browser-use.com/cloud/browser/quickstart) can also run under Hugo’s existing Playwright code. | The [current agent](https://browser-use.com/changelog) writes Python in a persistent interpreter. Its own [security guidance](https://docs.browser-use.com/open-source/secrets) describes the implications for secrets. A hosted browser introduces a network hop, third-party processing and session cleanup. | First option for a later scale trial. Keep Hugo’s own action restrictions. Do not expose the shared worker to unrestricted code generation. |
| [Camoufox, now Camoucat](https://camoubrowser.com/blog/2026-12-08-camoufox-is-becoming-camoucat/) | [Firefox-based engine](https://github.com/daijro/camoucat) under MPL-2.0 with browser automation support. | Self-hosting adds a second engine and a separate update cycle. The existing native adapter verifies an exact Chrome process. A Firefox driver needs its own identity and accessibility tests. | Consider for a specific authorized site that needs Firefox. No identified Firefox-only task in this pilot. |
| [CloakBrowser](https://cloakbrowser.dev/) | Chromium fork with a Playwright-compatible wrapper. | The wrapper is MIT. The [binary has separate terms](https://github.com/CloakHQ/CloakBrowser/blob/main/BINARY-LICENSE.md). The vendor lists a single-session free key and a promotional $19/month Solo plan. Its [OEM FAQ](https://cloakbrowser.dev/) distinguishes internal use from serving customers. Verify customer-facing terms with the vendor before shipping. | Skip. A different binary would need native identity validation and an update review. There is no measured Hugo benefit to justify that cost. |
| [BrowserOS and BrowserOS neo](https://www.browseros.com/open-source-ai-browser/) | Local Chromium-based assistant and a separate browser controlled via MCP. The latter works with logged-in sessions and replay. | AGPL-3.0 project with local or separately billed model options. It would require dedicated profiles per principal, limits on exposed tools and a clear policy for retained replays. | Useful to evaluate for a single-person assistant. A shared Instagram group should never inherit a personal signed-in profile. |

Hugo’s public viewer fetches checked HTTPS documents in Node, presents a sanitized link panel and prevents the browser from making its own network requests. Replacing Chrome alone would leave the fetch origin and site compatibility largely unchanged. Hosting the renderer would still leave HTTP requests on the Mac. The native adapter also requires a local process ID. [Playwright documents limitations of CDP connections](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp). A cloud trial must repeat the isolation, request interception and receipt tests.

## Costs at 1,000 requests

The examples below use published prices. Competing products were not timed. The 1,000-case tests below used simulated model replies and merchant responses.

* For a clear link, the new local path performs zero billable model selections. A request can still incur other application or messaging costs.
* For a less obvious link, [Astra pricing](https://developers.openai.com/api/docs/models/gpt-6.3-astra) gives an illustrative $0.020 for 2,000 uncached input and 100 output tokens. At that token mix, 200 selections would cost about $4. Real images, caching, output length and repeated turns change that estimate.
* [Browser Use Cloud](https://github.com/browser-use/browser-use/blob/main/CLOUD.md) lists a one-minute minimum and $0.06 per browser-hour. For 1,000 separate one-minute sessions, browser time is $1. At 2 MB of billable traffic each, [published traffic rates](https://browser-use.com/pricing) add $0.40 for direct traffic or $10 at the home-IP rate. Model and messaging costs are extra. Actual billed traffic depends on where pages load.
* The [hosted Browser Use agent](https://browser-use.com/pricing) separately quotes a $0.006 median task on BU Ultrafast. This is a vendor figure from a different workload. It cannot predict cost per verified Hugo booking.

The alternatives were researched from public materials. Only Hugo’s current and optimized paths were timed here. No new vendor account, subscription, browser binary, API key or personal login was added.

## Reproducible checks

* `npm run test:visits` tests 1,000 distinct requests in real Chrome contexts. The HTML and model choices are fixtures. A separate storage check verifies that simultaneous contexts have distinct cookies. Ten test families cover unique and duplicate labels, hours, admission prices, two-step navigation, abstention, transport failure, login or error pages, hostile page text and irrelevant prices.
* `npm run test:completion` runs 1,000 independent conversations across 25 scenarios. It uses the message processor, private approval, authenticated supplier protocol, a disposable PostgreSQL schema and the outbound delivery worker. The model, Instagram and merchant endpoints are simulated. Replayed messages, repeated approvals, concurrent checks, changed requests, missing receipts, test results and unavailable providers are included.
* `npm run test:completion -- --chrome` joins those layers. Three conversations use a real headless Chrome form, an isolated database, simulated Instagram events and an intercepted restaurant endpoint. A valid receipt produces a booking follow-up. A missing reference produces an uncertainty notice. Changed terms prevent the submission and produce a failure notice. The three cases generated two fixture submissions and one verified confirmation.
* `npm run test:computer` checks the controller and Python process. `npm run test:browser-tables` uses actual Chrome form controls and intercepted DNS and merchant traffic. Run these on a Mac with Chrome, Node and Python installed. The completion suite requires a dedicated local TEST_DATABASE_URL ending in _test.
* To compare future providers, measure matched tasks on the same permitted sites and connection, split cold and warm runs, and collect end-to-end median, p95, model turns, traffic, elapsed browser time, correct receipts and failed or duplicate writes. Include operational fees and failed attempts in the cost per verified result. A duplicate submission, cross-chat disclosure or false confirmation is a release blocker.

## Findings and fixes

The first 20 Chrome checks had four failures. Two duplicate-label cases picked the wrong URL, and two unavailable destinations returned HTTP 200. Hugo now asks for clarification on an exact-label collision. Empty pages, login walls, common challenge pages and error headings fail verification. These checks recognize common cases and cannot establish the accuracy of arbitrary third-party content.

The previous viewer launched a process and requested a visual selection for every visit. In 12 sequential runs of the same synthetic branch-menu case on this Mac, median time fell from 1,572 ms to 327.5 ms. This included actual Chrome and stubbed model replies, with zero Instagram or remote site time. Selection count fell from 12 to zero. For known sites the offline process closes after 45 idle seconds or retires after 64 tasks. Every job gets a new non-persistent context. One-off domains, native sessions and booking forms retain separate processes.

In live read-only checks under test load, the exact [Nuba branch menu](https://www.nuba.ca/menu?location=kitsilano) loaded in 4.01 seconds with no model selection. The [Big Way directory](https://www.bigwayhotpot.com/canada-locations) loaded in 3.57 seconds with one selection. Each is a single observation without Instagram delivery time.

### Browser exercise

All 1,000 distinct requests met their expected outcomes in the final Chrome batch. With four concurrent jobs, the batch took 390 seconds. Median time per case was 1.364 seconds and p95 was 3.133 seconds. These timings include local resource contention, with fixture sites and simulated model responses. There were 1,900 page reads, 900 navigation attempts and 200 simulated selector calls.

| Expected outcome | Cases | Passed |
| --- | ---: | ---: |
| Correct menu, hours, ticket price, two-step destination, hostile-text filtering or irrelevant price withheld | 600 | 600 |
| Stop on duplicate labels | 100 | 100 |
| Abstain with no matching option | 100 | 100 |
| Report a failed navigation without a retry | 100 | 100 |
| Reject an empty, challenge, sign-in or error page | 100 | 100 |

### Transaction exercise

The 1,000 conversations contained 1,040 synthetic incoming messages and 1,800 outgoing replies. Fixtures supplied 960 model responses, 880 signed quotes, 720 submissions and 200 status results. Exactly 400 conversations were expected to end with a verified success message. All 400 did. No incorrect success, duplicate submission or test reference in the chat was detected. Other scenarios included refusals, clarification, failed quotes, repeated approvals, uncertain receipts, and privacy suppression. The result measures these fixtures only.

A live provider must still accept the venue or product and return a matching receipt. See the [connection guide](action-providers.md) and [browser booking form contract](browser-tables.md). No paid order or real reservation was placed.

### Final checks on the deployed workflow

A native trace showed Chrome's window becoming hidden between a snapshot and dispatch. The driver now makes at most three pre-click visibility observations. It obtains a new reference after the same window recovers, verifies the process and title, and never retries a click. All seven driver tests and four consecutive two-click native exercises passed. The production Mac keeps native clicks off. The private dashboard and approved groups use the headless viewer.

One 390-pixel setup test timed out during concurrent load. It passed in 1.4 seconds in the targeted rerun without changing its timeout, and all 43 phone and desktop checks passed in a separate single-worker run. The production build and TypeScript checks passed.

The deployed Hugo account received one new Instagram request for the [Gastown menu](https://www.nuba.ca/menu?location=gastown) in the approved group. The browser and routing work queued the response after 4.36 seconds. Instagram recorded the one matching reply after 10.257 seconds total. The selection counter stayed unchanged. This request added no selection-model cost. Provider, hosting and network costs are separate. The earlier live Kitsilano check took 13.226 seconds and used one model selection. This two-sample comparison does not establish a typical Instagram latency.
