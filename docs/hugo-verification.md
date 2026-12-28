# Hugo pilot verification

See the [December 28 private DM, worker and model retest](hugo-capacity/private-release.md) for the latest results.

December 27, 2026. The release keeps the dedicated Instagram handle and the organizer’s server separate. The conversational name and dedicated dashboard are Hugo. Existing name aliases still work. A literal Instagram tag must identify the real account.

## What the checks measure

| Check | Observed result |
| --- | --- |
| `node --import tsx scripts/simulate-hugo.ts` | 582,072 distinct synthetic dialogues containing 2,876,304 messages. The harness rejects duplicates after normalization and disallows network calls. |
| `npm run test:bot-scale` and `npm run verify:bot-scale` | 110,000 distinct offline dialogues, 425,000 turns and 96,670 replies. |
| `npm run test:dining` | 112,920 synthetic food scenarios. Web results are fixtures. |
| `node --import tsx scripts/simulate-direct.ts` | 24,000 cases with synthetic messages, simulated model outputs and captured queue writes. |
| `node --import tsx scripts/simulate-group-cues.ts` | 248,000 cue checks, including late or missing answers, superseded prompts and unrelated replies. |
| TypeScript, unit and isolated PostgreSQL suites | 560 checks passed. Database tests exercise concurrent approvals, replay, deadlines, shared budgets, deleted sources and edited messages. |
| Phone and desktop with Chrome | 42 tests passed. This includes 10 dedicated dashboard tests covering private approval, expiry, errors, mobile links and separate DM controls. |
| `npm run test:browser-tables` | Real headless Chrome with simulated DNS, form and merchant. Each approved fixture produced one POST. Changed terms and mismatched receipts did not produce confirmations. The hosted-browser transport was separately mocked. |

The Hugo matrix contains 74,880 branch dialogues, 99,840 injection cases, 29,952 bulk-booking attempts, 39,000 quiet-chat cases, 21,600 late replies, 43,200 DM cases and 273,600 corrections. These are generated variations on defined cases. The suites overlap in behavior. They do not establish accuracy on arbitrary language or change the model weights.

## Live checks

The 17 synthetic assistant scenarios passed on the tested build. Six were answered locally. The 12 API responses used GPT-6.3 Astra and four search requests. Estimated model and search charges for that run were US$0.316. The average was US$0.0121 for chat and US$0.102 for a search response. Other runs and Instagram traffic have separate costs. These are usage estimates, not the account balance.

A separate six-call extraction check passed for a table, flight, lodging with a follow-up, a budgeted purchase and an unrelated travel question. It verified the draft details and destination links. It made no calls to merchants.

A signed webhook reached the dedicated worker. An unsigned event was rejected. Three explicitly authorized group messages each received one response. No contact details, queue entries, bookings, email sends or purchases were submitted.

* The first group test took 20.4 seconds end to end. The two restaurants were an estimated 20 and 30 minutes away. This motivated a second pass using the nearest licensed public businesses before web search. The same fictional situation with the revised code and live search returned Nuba and Donair Dude, about one and two minutes away. That comparison ran outside Instagram.
* The Big Way request took 17.4 seconds. Its incoming webhook took 13.2 seconds to arrive. Hugo queued a reply about 60 ms later. The delivered link matched the [778 Robson waitlist](https://gosnappy.io/lineup/?force=true&storeId=9043). The [Kerrisdale page](https://gosnappy.io/lineup/?force=true&storeId=9371) and Robson form were inspected without entering details. Both required consent to texts including offers.
* The final Instagram test requested a single pick for four people, including one vegetarian, with 15 minutes before a movie. Hugo returned [Donair Dude at 3209 West Broadway](https://order.toasttab.com/online/donair-dude-kitsilano-3209-west-broadway), three chicken donair pita wraps and one falafel rice plate, about two minutes on foot from Hollywood Theatre. The branch menu lists both items. The reply advised checking preparation time. It was queued at 7.3 seconds and arrived at 17.7 seconds. The search call was estimated at US$0.053.
* The composing endpoint acknowledged the signal. The receiving Instagram web tab showed no detectable typing label or animation in the foreground check. Mobile display remains unverified. There is no fake typing message.
* Separate live searches returned Vancouver bowling suggestions and the [Vancouver Aquarium site](https://www.vanaqua.org/). Exact walking times require a supported origin and a verified destination. Group limits, supported origins and privacy boundaries are in [the operator guide](group-bot.md).

## Regressions fixed during testing

* The Gilmore address contains the word Lougheed. Hugo now selects the street number correctly.
* Replies to older bot messages, passive plan agreements and scheduled suggestions now share the same admission checks. Local cancellation remains available when the budget is exhausted.
* An official page opened directly by the search tool can support a requested link. Restaurant results still require live search. Hugo discards unsupported travel estimates and redirects. Toast item URLs now point to the same branch’s full menu.
* The previous walk ceiling excluded a verified 32-minute route. The map now covers up to 45 minutes. Menu selection starts with brands within an estimated 15 minutes and ranks verified walks before returning the choices.

The next external milestone is an authorized provider for the chosen venue. See [browser setup](browser-tables.md) and the [Instinct research](hugo-instinct-research.md). A production rollout also needs private linked identities for each customer before personal services can be shared.

## December 27 follow-up on group plans and Big Way

The latest staged Hugo deployment passed 363 unit tests, 321 isolated database and delivery tests, 49 Chrome checks, the production build and the scenario suite. The independent replay verified 100,000 distinct planner conversations with 354,000 turns. The separate completion test ran 1,000 fictional conversations across 25 scenarios. These exercises used fixtures for Instagram, the merchant and model calls. The [model comparison](hugo-model-comparison.md) describes the separate paid API trials.

The authorized browser check used one private conversation with Hugo. It asked for the Big Way waitlist, selected Coquitlam Centre and cancelled after Hugo asked for the required details. It supplied no contact details. Both attempts left zero form drafts. The branch lookup verified the live form in cloud Chromium. No one joined a queue. Group plan detection, heart votes, pinning, and the 24-hour reminder were checked using simulations only.

| Time measured by the worker | First live run | Repeat with the preview |
|---|---:|---:|
| Request to branch question | 5.894 s | 5.053 s |
| Branch choice to required fields question | 9.536 s | 3.799 s |
| Cancellation to acknowledgement | 3.901 s | 4.141 s |

Times run from the Instagram message timestamp to the provider acknowledging the outgoing message. For the branch choice on the second run, preparation including incoming transit took 981 ms, the queue 74 ms, message verification 1,589 ms and sending 1,155 ms. The second run recorded one browser admission for the full interaction. Only one before-and-after pair was measured. Changes in load, the delivery service and the time between messages can affect results.

For a repeatable check, run the private form integration suite and the preview tests. Exercise the normal route, a different branch, a stale preview, an unavailable browser, a missing reply, cancellation and a second webhook for the same answer. Live testing should use the intended dedicated account. Stop at the details question and cancel the test draft.

## December 28 · Official Instagram private messages

Deployment `hugo-instagram-n7fudja2d` passed the production health check and the private operator dashboard reported 19 provider routes. The worker was active with no enforcement hold and no overdue deliveries. The release entered **verify** mode. Unipile was still handling both types of conversation during this check.

### What was verified live

- The dedicated Hugo app is connected to the Matthew Chan business portfolio. Its selected Unified Login configuration requests only `instagram_basic` and `instagram_manage_messages`. The existing lockmessage callback was left intact.
- Meta verified `https://hugo-instagram.vercel.app/api/meta`. The dashboard listed exactly `messages` and `message_reactions` as subscribed on v27.0. A wrong verification token returned 403. The valid challenge returned the exact digits, including leading zeros. The POST handler rejected unconfigured traffic with 503.
- In a private Instagram browser conversation, the first reply described a sea otter. The follow-up “what does it eat?” identified the same animal and listed its food. Two questions produced two visible replies, two distinct provider receipts and no duplicate sends.

| Question | Before Hugo received it | Processing | Verification | Send | Total to provider receipt | Model calls added |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| What is a sea otter? | 6.074 s | 2.146 s | 1.821 s | 1.919 s | 12.076 s | 1 Kimi Flash |
| What does it eat? | 0.811 s | 3.277 s | 1.528 s | 1.402 s | 7.107 s | 1 Astra |

Totals also include queue and dispatch time. These measurements describe the live Unipile route. They give no estimate of production Meta latency.

### Automated coverage

The release passed 415 unit tests, 401 database and delivery checks, the production build with types, 49 phone and desktop browser checks, and the 100,000-conversation replay. The Graph tests used simulated HTTP responses and isolated PostgreSQL schemas. They covered both login types, signatures, cross-account isolation, identity mismatch, replay, DM and group separation, opt-outs, the 24-hour reply window, calendar alerts, throttling, reminder reserves and enforcement pauses. No live group messages were sent.

### Remaining activation evidence

At deployment, the Instagram tester role was pending and the Unified Login permissions were ready for testing. A callback subscription alone cannot prove the Instagram account granted access. Complete [the Meta setup checks](hugo-meta.md#connect-and-verify), verify the correct Hugo ID and subscription, observe a recent signed DM in verification mode, and repeat the two-turn browser check after the dashboard reports the Meta route. Compare the Graph sends and Unipile sends before and after the test. Preserve existing opt-outs and pending reminders.

The dashboard required Tech Provider registration before requesting Advanced Access. It warned that registration is irreversible. No registration, App Review submission or publication was made. Hugo uses one operator-owned professional account. Reassess this scope before offering connections to other businesses.

### December 28 · Tester invitation accepted

Meta listed @hugothedog.co as an Instagram Tester and enabled token generation for that account. The account ID and Meta signing secret were deployed in `hugo-instagram-jja728rdm` with the same tested source. The production callback returned 200 for an exact verification challenge and 403 for the wrong verification token. A locally signed empty batch returned 200. Unsigned and modified requests each returned 401. The 47 targeted Meta tests passed.

These checks did not generate an inbound message or a signed DM proof. The dashboard still showed Unipile delivering messages and the Meta route in verification mode. The Instagram grant for Hugo is separate from the tester invitation. Use only the official login for @hugothedog.co and verify the resulting server credential before changing the route.

### December 28 · Meta delivery active for Hugo’s pilot

The Unified Login callback at `/api/meta/login` exchanged the authorization code on Hugo's server. It verified the professional account ID and exact username before storing the credential. The one-time grant was consumed and the database contained no outstanding pairing records. The existing lockmessage integration was left untouched.

The live Graph subscription readback used `app_id`. The client now handles that field and the earlier `id` format and rejects contradictory values. The authenticated account readback confirmed both `messages` and `message_reactions` for the dedicated Hugo app. During verification, two private test messages produced fresh signed webhooks. The existing route delivered one answer to each. There were no old private opt-outs, queued messages or reminders blocking activation.

The worker switched to Meta for private DMs at 16:42:30 UTC on deployment `hugo-instagram-ph8f99cb5`. The next two private messages came from the operator’s signed-in Instagram browser. Both replies were visible in the conversation. Meta reported two HTTP 200 sends with distinct provider receipts, and the Unipile send count stayed unchanged.

| Private DM | Model | Ingress | Processing | Meta send | Total to provider receipt |
| --- | --- | ---: | ---: | ---: | ---: |
| What is a red panda? | Kimi Flash | 858 ms | 2,129 ms | 5,452 ms | 8,562 ms |
| What does it mostly eat? | Astra | 1,610 ms | 3,185 ms | 2,363 ms | 7,259 ms |

The follow-up correctly identified red pandas and bamboo. The two samples include one model call each. Totals include dispatch, checks and queue time. They cannot establish a speed improvement or general availability.

The final regression suite passed 427 unit tests, 412 database and delivery tests, 49 phone and desktop browser tests, the 100,000-conversation replay, and a production build with type checks. A separate 70-test Meta run passed. Two approved group chats remain on Unipile. Group behavior was checked with fixtures only. Meta public release, business verification, and Advanced Access remain separate from this pilot. The Publish page listed the privacy policy URL as an outstanding item.

### December 28 · Public launch with Standard Access

The operator confirmed that only @hugothedog.co will connect its professional inbox. Meta’s Unified Login setup explicitly lets direct developers skip App Review when building solely for their own business. The dedicated app was published with Standard Access. The dashboard status and App Mode Change alert both confirmed live mode. No Tech Provider registration or Advanced Access request was made. Revisit [Meta’s access guidance](https://developers.facebook.com/documentation/instagram-platform/app-review) before connecting client accounts.

The [privacy policy](https://hugo-instagram.vercel.app/privacy-policy) and [deletion instructions](https://hugo-instagram.vercel.app/data-deletion) returned public HTML without login and were saved in the Hugo app. Both URLs matched after a dashboard reload. The operator chose private Instagram DMs to @hugothedog.co for manual requests. Check the Instagram inbox and message requests directly, including requests from people who have stopped automation. Verify the requester's account, review any outstanding orders and handle deletion individually. Never use the account-wide disconnect control for a single user.

Publication and delivery are checked separately. The first private message after publication reached the worker, but Meta rejected the send with HTTP 400. The browser and Graph history showed no reply. The old ledger retained only the HTTP status. During verification, the Unified Login history endpoint returned 21 messages despite a requested limit of 20. The client now validates the whole bounded page and returns at most the 20 newest messages. Rejection diagnostics report only the status, category and numeric Graph codes. The 72 Meta tests passed locally, including private-message isolation and diagnostic redaction.

The next send returned HTTP 400 with Graph code 100 and subcode 2534002. Deployment `hugo-instagram-1nn2q9egy` omits the outbound `reply_to` field on Meta DMs while keeping source IDs for internal context, cancellation and duplicate prevention. Group quotes continue through Unipile. The two rejected messages were left untouched.

| Browser check after the fix | Model | Ingress | Processing | Send | Total to Meta receipt |
| --- | --- | ---: | ---: | ---: | ---: |
| One-sentence question about a capybara | Kimi Flash | 1,409 ms | 2,116 ms | 1,414 ms | 5,127 ms |
| Follow-up asking which continent it is native to | Astra | 966 ms | 2,135 ms | 644 ms | 3,916 ms |

Both replies appeared once in Instagram. The second identified South America. Two HTTP 200 sends produced two distinct Meta receipts, one additional call to each model and zero Unipile sends. The build, type check, 559 unit tests, 413 database tests and three targeted privacy browser checks passed. Cloud health and Unified Login identity and subscriptions were verified. This existing private conversation was the only Meta DM thread at the time of the check. A first-time message from an unrelated public account remains unverified. Publication does not attest to business verification.

## Private typing and concurrent arrivals

December 28, 2026, 17:48 UTC. The live release passed 559 unit tests, 439 database tests, type checking and a production build. [Readiness](https://hugo-instagram.vercel.app/api/health/ready), privacy and deletion pages returned HTTP 200. The account, webhook authentication, heartbeat and Meta subscription checks passed. The worker had no overdue events, due deliveries or enforcement holds in the final sample.

### Release decision

Keep the existing pilot small. Both [10,000-user simulations](hugo-capacity/evidence/simultaneous-method.md) persisted every signed test event. Only 36 replies per cohort were sampled with simulated provider delays. At 1.65–1.67 replies/s around 500 ordinary replies could complete in five minutes. An aged question at 301 seconds produced no response. Sending 10,000 answers within that window would take at least 33.4 replies/s and roughly 118 concurrent slots at the sampled 3.53 seconds of provider work per turn. That excludes overhead, typing and headroom. Do not simply raise the worker count. The live database has a 20-connection worker role and 60 server connections. It showed 13 open connections and 14.18 MB total across the database. Two clients made 28 simple read-only queries with median 48 ms and p95 50 ms from the Mac. Production write and worker capacity at launch traffic remain unproven.

### Browser and group checks

The browser test verified the sender's account and confirmed the recipient profile pointed to @hugothedog.co. Both prompts received one answer. The follow-up used the first question's context. Both Meta sends and all four automatic typing actions returned HTTP 200. Unipile send volume was unchanged.

| Question | Model | Ingress | Processing | Queue | Send | Receipt time |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| How a bee communicates food location | Kimi | 1,318 ms | 2,425 ms | 86 ms | 1,064 ms | 4,988 ms |
| Whether the dance works in a dark hive | Astra | 790 ms | 4,336 ms | 57 ms | 935 ms | 6,181 ms |

Receipt time includes dispatch and verification. A separate display test used two pairs of the same native sender actions in that conversation. No additional chat messages were sent. The browser inserted and removed a 65-pixel row with animated dots. These tests cover Instagram Web. iPhone display and first-time public users were not tested.

The live database showed two enabled groups. The 24-hour delivery sample before deployment included 57 successful group sends and one unavailable attempt. Group traffic routes through Unipile. The release tests used group fixtures to avoid messaging other people. [Unipile](https://developer.unipile.com/v2.0/docs/list-provider-features) lists Instagram group chats and presence, with no typing support.

### Meta review checklist

The [Hugo app](https://developers.facebook.com/apps/4916919371861166/app-review/submissions/) showed Published and zero required actions. Its separate App Review draft includes only the two required Instagram permissions. Submit for review was disabled. Verification showed an incomplete business portfolio, and reviewer instructions needed review. No review request was sent and no ownership or registration changes were made. The setup panel allows direct developers working only on their own Instagram business to skip this step. [Meta's access guide](https://developers.facebook.com/documentation/instagram-platform/app-review) describes the scope of Standard and Advanced Access. Never represent Hugo as managing other businesses' accounts unless the product actually changes to do that.

If pursuing Advanced Access, the portfolio administrator must complete the appropriate Meta verification. Check app settings, allowed usage, data handling responses and reviewer instructions against the current service before signing. Provide a recording from a permitted account showing the private message, the typing indicator and a real delivery. Check for a submission receipt and a status other than Not submitted before reporting that a request has been filed.

- For `instagram_basic`, Hugo matches the authorized professional account ID and username to the single configured @hugothedog.co account to prevent accidental delivery from an unrelated inbox.
- For `instagram_manage_messages`, Hugo receives signed events from that inbox, determines the sender's question or requested reminder and replies in the same eligible private conversation. A stop disables further automation in the conversation. Group support is separate.
- For reviewer testing, open @hugothedog.co in Instagram, message the account with a simple question and then ask a contextual follow-up. Verify one reply per question and check that the typing action disappears. A separate first contact from an account without an app role is still needed to verify public reach.
