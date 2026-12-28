# Hugo pilot controls

These controls apply to the dedicated Hugo account. The launch review and its original evidence describe an earlier release. Use the current code and operator dashboard for deployment settings.

## Group launch boundaries

Meta’s [Instagram messaging documentation](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api) limits conversations to one customer. Hugo’s private DMs use Meta. The separate Unipile connection sees the bot account and can receive inbox events. Routing DMs through Meta does not disconnect Unipile or authorize third-party group automation. A restriction on the shared account can interrupt both routes.

1. Leave new group enrollment manual. Check the group in Instagram, ask participants before enabling Hugo, then approve that specific conversation in the operator dashboard. A member can send **Hugo stop**. Private chats and groups are never interchangeable.
2. To limit expansion, optionally set `HUGO_UNIPILE_GROUP_LIMIT` on the dedicated server. This is an integer count of active approved groups. Leaving it unset preserves manual approval without another ceiling. Zero freezes additions and unmuting. Lowering the value leaves existing groups unchanged. To suspend their activity use the dashboard’s group mute control. Group opt-outs cannot be undone there.
3. With Meta handling DMs, Hugo checks the linked account, current approval, group type, selection, mute and stop flags before each Unipile history, reaction, attachment, typing, pin or send request. Operators can still browse group metadata to approve a new group. A failed private message never gets rerouted through Unipile.
4. Before opening more groups, check the actual Unipile dashboard under **Configuration → Rate limits**, confirm platform permission for the intended workflow and projected volume, then assess the busiest minute and rolling day for each route. Measure account, chat and history checks as well as sends. Do not translate Meta’s DM throughput into group capacity. Keep groups limited to the approved pilot while authorization or capacity remains uncertain.

## If Instagram issues a warning

A signed account lock, a locked account check or a recognized restriction, warning, checkpoint or provider-side limit response pauses work across workers. A user typing a warning in a message cannot trigger this. Hugo can only act on signals the provider exposes. If a warning appears only in Instagram, use **Pause** immediately. A request already dispatched may finish.

1. Check the dedicated account in Instagram and Unipile. Resolve any challenge or restriction through the provider. Leave Hugo paused while access is uncertain.
2. Open the private operator dashboard with `npm run bot:open`. Review the reason and time. Clearing a hold discards queued sends, plans, unsent drafts and reminder jobs from before review. A prior manual pause stays in effect.
3. Choose **I resolved the warning · clear hold** after review. Hugo checks the linked identity and rejects an old approval if a newer incident has arrived. Reconnection alone cannot clear the hold.
4. Check readiness and the usage panel before accepting new requests. Ask for fresh instructions for any interrupted commitments. Check with a merchant directly about an uncertain booking before attempting it again.

[Unipile’s rate-limit headers](https://developer.unipile.com/v2.0/docs/rate-limits) report a single window and do not identify its scope. On a Unipile API 429 Hugo waits across the affected account’s Unipile routes for the longer of the retry delay and valid quota reset, with a one-hour fallback when neither is available. Plain 429s use the retry delay or fallback. The hold survives worker restarts and includes reminder sends. Explicit account removal remains possible. A [provider-side limit](https://developer.unipile.com/v2.0/docs/provider-limits-and-restrictions) instead pauses the account for review. Never automatically replay an ambiguous send.

## Usage and scheduling

While visible, the authenticated dashboard refreshes every ten seconds. Expand **Connected services & usage** and **Instagram API usage by endpoint**. It reports all 12 Unipile routes in the Hugo adapter, including failures, throttles, cache hits, locally held attempts, reminder calls and available provider counters. Unknown means no current trustworthy header. Rolling 60-second and 24-hour counts begin when the ledger goes live. Other tools or users of the same provider account can also spend quota.

The ledger stores a method and route template, a keyed account digest when available, timestamps, counts and response metadata. It excludes DM text, raw account or chat IDs, URLs, credentials and response bodies. Maintenance removes records older than 26 hours.

Hugo’s local Unipile ceilings are 50 calls per rolling minute and 3,000 per rolling day per account and route, including directory, typing, pin and attachment routes. These are internal ceilings with no guarantee of safe volume. On the five delivery routes, Hugo reserves at least 5 per minute and 300 per day for scheduled work. These cover account checks, chat checks, history, reactions and sends. Upcoming reminders can increase that reserve. Smaller reported provider windows also apply. The provider can still refuse a request.

Hugo can run up to four workers per instance and six across the deployment by default. PostgreSQL leases coordinate instances. Within one chat, event time and enqueue order break ties. Delivery uses due time and enqueue order. Scheduled work has priority across chats. Preflight checks for changed or cancelled requests still apply. See [launch capacity](launch.md) for private DM limits and current results.

## What someone in a chat can do

- Send “cancel reminder” in a DM, or “Hugo cancel reminder” in a group. Reply directly to a specific confirmation if there are several. “Hugo stop” opts out of that chat. These commands work locally in verified chats when the request budget is exhausted. During a hold or provider outage, there may be no acknowledgement. The signed message must reach Hugo.
- Cancelling a local request does not cancel a reservation already made with a merchant.
- In a private DM try “Hugo remind me tomorrow at 8am to stretch, add to calendar”. Or reply “add to calendar” to a personal reminder confirmation. Open the private link and save the event with notifications enabled. Anyone with the link could use it, so keep it private. It expires when the reminder is due or after 24 hours, whichever comes first. Cancellation or opting out invalidates outstanding links. Delete an imported event separately. Calendar alerts depend on the calendar app and device settings. Group chats never receive personal calendar links.

## Repeatable checks and historical pilot results

Run `npm run qa` with the isolated test database. The capacity checks in `tests/direct.db.ts` and `tests/provider-usage.db.ts` cover conflicting claims, approvals, pauses, stops, exhausted budgets, priority and actual HTTP dispatch counts with a fake transport.

The table below predates fair per-user limits. The 300-admission figures describe the previous release.

| Local scenario | Result |
| --- | --- |
| [Cancellation at the cap](evidence/controls-cancellations.jsonl) | 300 admissions before and after. Zero pending after cancellation. Stop persisted with no extra send. |
| [Four unrelated chats](evidence/controls-workers.jsonl) | Four simulated workers overlapped all four deliveries in 3.75 seconds. The [old worker](evidence/worker-results.jsonl) took 14.95 seconds under the same injected delays. |
| [1,000 simultaneous requests](evidence/controls-workers.jsonl) | 100,000 stored test threads. In each separate 1,000-request run, 300 passed the hourly admission cap. The reminder run scheduled 300 future jobs. |
| Concurrent provider admission | 60 competing regular attempts produced 45 dispatches and 15 holds. Five reminders used the remaining slots. The sixth was held. |

The four-worker benchmark measures cross-instance behavior with a simulated provider. Only the endpoint pressure tests exercise the real quota adapter against fake HTTP. These tests do not establish permission for group automation or capacity for 100,000 active people.

To repeat the local measurements from the repository root, run `node --import tsx docs/hugo-capacity/worker-bench.mjs --cancel-check` and `node --import tsx docs/hugo-capacity/worker-bench.mjs --worker`. Each uses its own local test schema. No live traffic is generated.

## Production verification on December 28, 2026

The staged Hugo build passed 131 conversation checks, 388 unit tests, 378 database and delivery tests, 49 browser checks, the 100,000-conversation planner regression set, and the production build. The release fingerprint matched the isolated QA run before promotion. The planner regression set uses stored cases and does not simulate 100,000 live users.

One private Instagram browser test produced one confirmation and one timed reminder with separate provider receipts. The signed-in operator panel reported two sends, one reserved reminder send, 2,913 sends remaining out of 3,000 in the reported window and no errors or throttles. The public status response contained no operator profile. These are point-in-time readings. No Instagram load test or manufactured account restriction was run.

| Measurement | Result |
| --- | --- |
| Acknowledgement from message timestamp through send response | 7.408 s |
| Arrival delay | 1.746 s |
| Dispatch and preparation | 0.208 s |
| Queue | 0.071 s |
| Account, chat and history checks in parallel | 1.527 s |
| Provider send | 3.856 s |
| Scheduled job claim after target | 35 ms |
| First observed provider receipt after target | 3.499 s |
| Calendar file | Valid task and event-time alarm before the deadline. HTTP 404 after expiry. No calendar event was installed. |

The provider supplied no active account-read allowance in this sample. The release recorded 22 list reads across the observation window. Watch for recovery reads using a large share of the directory quota when chats are busy.
