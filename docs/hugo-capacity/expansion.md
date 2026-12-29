# Hugo capacity expansion · December 28, 2026

> [Latest worker recovery, AI capacity and group limits](recovery.md) · This page records an earlier configuration.

**Continue the limited rollout.** The production worker ceiling has increased from 12 to 30. The strongest live model test is six short factual questions per second. The deployed database and worker tests use synthetic inputs, model replies and Instagram responses. Neither test validates 10,000 simultaneous live conversations.

## Released changes

- The application role permits 36 PostgreSQL connections, up from 30. The server still has a 60-connection limit. Its transaction pool can be tighter than the role limit. The server size, billable plan and model spending limits are unchanged.
- Up to 30 shared worker leases, up from 12, with 12 per function instance, up from four. The six data connections and three control connections per process stay bounded. These settings apply to this deployment. New installations keep conservative defaults.
- During a backlog the one-minute recovery job can reclaim expired leases, watch for released slots and ask for additional workers through an authenticated, nonrecursive endpoint. The caller checks the canonical host and deployment ID. Extra calls cannot guarantee placement on different machines.
- Workers wait for outstanding typing actions before exiting. Replies still go out while those actions are in flight. A two-second idle timeout protects short database control transactions against a disappearing client. It does not limit the length of model calls, form submissions or normal application transactions.
- Short requests such as “one line pls” keep otherwise eligible questions on Kimi. A narrow set of immediate factual follow-ups stays on Astra with just the relevant previous exchange. The test request shrank from 7,318 to 1,130 serialized bytes. Kimi receives no chat history. Complex requests retain their original context and validation.

## Deployed infrastructure

A disposable, access-controlled deployment used the same region and managed PostgreSQL service with a temporary role and schema. The test role could not access the production schema. No Instagram sends or real customer records were involved. The operator invoked functions remotely. Each function generated or processed synthetic signed events through the application parser, ingress queue, leases, worker loop, rate checks and receipt handling. The source-to-receipt timings exclude the real Instagram network, webhook transport and phone display.

Each wave started with 37 turns followed by 1,200 more at 12 per second for 100 seconds. Every tenth batch included a replay. The model delay was 1,200 ms and delivery was 850 ms. Each run deliberately lost a worker after a committed reservation by rejecting the final transaction in the fixture schema. A separate worker generation handed off after 37 seconds. The 75-second claim lifetime was real. Replacement invocations were explicitly started to observe recovery independently of the cron schedule.

The first run exposed a stalled database lock after worker exit. PostgreSQL showed a connection idle inside the shared quota transaction, six lock waiters and timed-out clients. It stalled after 461 receipts and left 14 unavailable and 762 pending. A regression test independently reproduced the invocation returning while typing was still in flight. The fix waits for that work on shutdown and limits idle time inside control transactions.

[Machine-readable results](evidence/expansion.json) include the aborted run. Each completed run checked the source, recipient, response text and unique delivery receipt. All three recovered the interrupted turn once, with no pending, expired or duplicate text deliveries.

| Shared slots after the fix | Receipts | Mean | Median | p95 | Longest, including recovery |
|---|---:|---:|---:|---:|---:|
| 36 | 1,237 / 1,237 | 3.101 s | 2.955 s | 4.052 s | 77.601 s |
| 24 | 1,237 / 1,237 | 4.746 s | 3.367 s | 9.724 s | 77.387 s |
| 30 | 1,237 / 1,237 | 3.074 s | 2.948 s | 4.022 s | 77.781 s |

At 24 slots the time before processing rose as the backlog grew. The last 10-second bucket averaged 9.91 seconds. For the 30-slot run we also started a third worker invocation sooner and kept it active for longer. The results reflect both changes. The measured mean delay to dispatch fell from 2,453 to 859 ms. The final run delivered 687 of 1,237 within three seconds and deferred 133 optional typing actions, with zero held text replies. Excluding the deliberate interruption, the average was 3.014 seconds. A three-second guarantee would be misleading.

Use 30 as a ceiling, with 12 per invocation. Three fully allocated processes can use 27 database clients, leaving nine within the 36-connection role limit. Other invocations can still compete for the pool. During the last run a sample showed 16 database connections for the isolated role and 28 client connections server-wide. This was a point-in-time observation. The test explicitly started the workers, so it cannot establish automatic scale-out speed. The database service tier and connection pool still need monitoring. A stopped worker was simulated through a failed transaction and an abandoned lease. No production process was killed.

## Live AI and spend

- The first paid check targeted 720 standalone questions plus 60 plan decisions over two minutes. All 60 Astra decisions passed. The direct Kimi path passed 325 of 329 attempts before the guard stopped it on four failures. The 391 unstarted questions count as missed. No HTTP rate limit was reported.
- The second check exercised normal routing and fallback at six questions per second for two minutes. All 720 matched the expected fact. Four Kimi timeouts were recovered through Astra. Median model time was 0.953 seconds, p95 was 1.258 seconds and the slowest was 4.974 seconds. The fixed prompts repeat. They cannot predict conversational accuracy on arbitrary traffic.
- Estimated reported charges across the two probes were $1.07. Timed-out calls may incur unreported charges. The second workload alone cost approximately $0.148, equivalent to $2.05 per 10,000 equally short turns. From the first sample Astra plan decisions averaged $0.01455 each. One thousand such decisions alone would be about $14.55. This excludes live tools, long context, hosting, group transport and notification costs. No automatic spending increase was made.

## Automated checks

The full suite passed with 131 conversation cases, 438 unit tests, 100,000 replays, 496 delivery and database checks, a production build and type check, and 49 phone and desktop checks. The replays test conversation logic independently. The [earlier 10,000-user burst](readiness.md) used different settings. This run did not certify simultaneous delivery at that scale.

## Further verification

The dedicated mixed transport tests use real queue and reservation code against local PostgreSQL with both HTTP transports intercepted. At 12 workers with a 2.116-second model delay and 1.414-second send delay, 24 chats received all 48 ordered replies despite 48 replays. P95 measured from burst start was 15.97 seconds. Twelve due reminders, eight ordinary replies and two withdrawal acknowledgements arrived. Four cancellations or opt-outs suppressed delivery. A separate quota test protected five group reminders and one private reminder and released the ordinary group reply once after capacity returned. Provider permission, real group limits and production reminder precision still need ongoing observation.

Run `npm run qa` and `HUGO_PRESSURE_REALTIME=1 node --env-file-if-exists=.env.local --import tsx --test tests/worker-pressure.db.ts` with an isolated test database. The paid checks use explicit staging flags `--paid-synthetic --sustained` and `--paid-synthetic --sustained --routed`. Never promote those builds. The disposable deployment probe is separate from the released app and cannot be invoked through its public routes.

## Production verification

The released build verified 30 shared slots, 12 per process and the authenticated worker configuration. The three public health probes returned HTTP 200. The worker endpoint returned 401 to a missing credential and a stale deployment claim, and 202 to a valid request for the current deployment. The account identity, connection, webhook scope and heartbeat checks passed. The temporary SQL schema, test role and eight probe deployments were removed.

A signed-in browser showed one reply to each of three private Instagram messages. The provider recorded three distinct receipts. Hugo answered a one-line question, kept the subject of a follow-up without being given its name again, and acknowledged a thank-you. Model counters moved once each for Kimi and Astra. No group received a live test message.

| Turn | Ingress | Dispatch | Processing | Queue | Send | Verification | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Standalone, Kimi | 971 ms | 88 ms | 2,118 ms | 179 ms | 774 ms | 15 ms | 4,145 ms |
| Follow-up, Astra | 784 ms | 54 ms | 3,897 ms | 40 ms | 537 ms | 7 ms | 5,319 ms |
| Thanks, no model | 898 ms | 76 ms | 41 ms | 54 ms | 584 ms | 9 ms | 1,662 ms |

Mean time from message timestamp to provider receipt was 3.71 seconds for these three turns. The two generated answers averaged 4.73 seconds. These timings exclude device display. Processing, which includes the model, took most of the time on both generated answers. Adding workers alone cannot remove that wait.

## Repeating the deployment check

The one-off harness in `scripts/hugo-deployed-probe.ts` is excluded from normal releases. In a separate protected deployment use a dedicated, expiring database role with access only to the disposable schema. Initialize the application schema, synthetic organizer, enabled cloud flag and test tables `mock_receipt(peer text primary key, arrived timestamptz default clock_timestamp())` and `bench_control(job text primary key, stamp timestamptz default clock_timestamp())`. Limit the lease table to the target number of slots. Only the ticket digest, expiry, role and per-instance width belong in the test build.

For the loss scenario, install a temporary before-update fixture trigger on that schema's events table which raises “worker lost” when an AI claim already exists and the new body becomes null. Run the boot step, verify one abandoned reservation, then remove the trigger. For the 30-slot run invoke handoff, work and feed together. Start a second work invocation after eight seconds and replace the handoff worker when it exits. Use a distinct job name for every call. Wait for all functions before auditing with `n=1237`. Verify matched recipients, completed receipts, duplicates, claim recovery, held sends and latency. Remove the test deployment and database fixtures after the audit.

Keep public traffic limited until a representative mix of longer conversations, bookings, reminders and group traffic passes a sustained test within provider budgets. Check worker placement and queue age on the live service. Stop expanding if replies expire, duplicate, reach the wrong chat, or trigger enforcement.
